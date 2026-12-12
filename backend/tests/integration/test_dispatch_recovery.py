"""Order dispatch after the commit: partial failures, redispatch and error classification."""

import uuid
from collections.abc import Iterator
from contextlib import contextmanager

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from app.core.cache import DASHBOARD_SUMMARY_KEY, cache_get, cache_set, redis_available
from app.core.database import SessionLocal
from app.modules.orders import service
from app.modules.orders.models import Order, OrderEvent, OrderStatus
from app.modules.orders.schemas import DispatchRead


def _product(client: TestClient, sku: str) -> str:
    response = client.post(
        "/api/v1/products",
        json={
            "sku": sku,
            "name": sku,
            "category": "Lighting",
            "price": "4.00",
            "stock_quantity": 9,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _order_payload(product_id: str, key: str | None = None) -> dict:
    return {
        "idempotency_key": key or str(uuid.uuid4()),
        "customer_name": "Dispatch Customer",
        "items": [{"product_id": product_id, "quantity": 1}],
    }


def _events(order_id: str) -> list[str]:
    session = SessionLocal()
    try:
        return list(
            session.scalars(
                select(OrderEvent.event_type)
                .where(OrderEvent.order_id == uuid.UUID(order_id))
                .order_by(OrderEvent.created_at, OrderEvent.id)
            )
        )
    finally:
        session.close()


def _order(order_id: str) -> Order:
    session = SessionLocal()
    try:
        order = session.get(Order, uuid.UUID(order_id))
        assert order is not None
        return order
    finally:
        session.close()


@contextmanager
def _row_locked(order_id: uuid.UUID) -> Iterator[None]:
    """Hold FOR UPDATE on the order row in a separate session, as a busy worker would."""
    holder = SessionLocal()
    try:
        holder.execute(text("SELECT 1 FROM orders WHERE id = :id FOR UPDATE"), {"id": order_id})
        yield
    finally:
        holder.rollback()
        holder.close()


@pytest.fixture
def fast_lock_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(service, "LOCK_TIMEOUT", "200ms")


def test_publish_accepted_but_event_not_recorded(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, fast_lock_timeout: None
) -> None:
    """The audit's lock-contention case: the broker accepts, the event write times out."""
    product_id = _product(client, "DISP-EVENT")
    published: list[int] = []
    holders: list = []

    def accept_then_lock(order_id: uuid.UUID, attempt: int) -> DispatchRead:
        published.append(attempt)
        context = _row_locked(order_id)
        context.__enter__()
        holders.append(context)
        return DispatchRead(status="confirmed", attempt=attempt, detail=None)

    monkeypatch.setattr(service, "publish_order_task", accept_then_lock)
    payload = _order_payload(product_id)
    try:
        response = client.post("/api/v1/orders", json=payload)
    finally:
        for context in holders:
            context.__exit__(None, None, None)

    assert response.status_code == 202, response.text
    body = response.json()
    assert published == [1]
    # The response reports what the broker did, and says it was not recorded.
    assert body["dispatch"]["status"] == "confirmed"
    assert body["dispatch"]["attempt"] == 1
    assert "could not record" in body["dispatch"]["detail"]
    # No dispatch event was invented.
    assert _events(body["id"]) == ["order_created"]
    stored = _order(body["id"])
    assert (stored.status, stored.dispatch_attempt) == (OrderStatus.PENDING.value, 1)

    # The browser's same-key retry returns the same order. Attempt 1 was published but
    # its result is not in the history, so a later read cannot know it: uncertain.
    replay = client.post("/api/v1/orders", json=payload)
    assert replay.status_code == 200
    assert replay.json()["id"] == body["id"]
    assert replay.json()["dispatch"] == {
        "status": "uncertain",
        "attempt": 1,
        "detail": service.NOT_RECORDED,
    }

    # Manual redispatch still works once the row is free.
    monkeypatch.setattr(
        service,
        "publish_order_task",
        lambda order_id, attempt: DispatchRead(status="confirmed", attempt=attempt),
    )
    retried = client.post(f"/api/v1/orders/{body['id']}/retry")
    assert retried.status_code == 202, retried.text
    assert retried.json()["dispatch"] == {"status": "confirmed", "attempt": 2, "detail": None}
    assert _events(body["id"]) == ["order_created", "order_redispatched", "dispatch_confirmed"]


def test_attempt_not_advanced_means_nothing_published(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, fast_lock_timeout: None
) -> None:
    product_id = _product(client, "DISP-ADVANCE")
    published: list[int] = []
    holders: list = []
    created_ids: list[uuid.UUID] = []

    def lock_after_commit() -> None:
        # Runs right after the order commit and before the attempt is advanced.
        session = SessionLocal()
        try:
            order_id = session.scalar(select(Order.id).order_by(Order.created_at.desc()))
        finally:
            session.close()
        assert order_id is not None
        created_ids.append(order_id)
        context = _row_locked(order_id)
        context.__enter__()
        holders.append(context)

    monkeypatch.setattr(service, "_invalidate_dashboard", lock_after_commit)
    monkeypatch.setattr(
        service,
        "publish_order_task",
        lambda order_id, attempt: (
            published.append(attempt) or DispatchRead(status="confirmed", attempt=attempt)
        ),
    )
    try:
        response = client.post("/api/v1/orders", json=_order_payload(product_id))
    finally:
        for context in holders:
            context.__exit__(None, None, None)

    assert response.status_code == 202, response.text
    body = response.json()
    assert published == []
    assert body["dispatch"]["status"] == "not_dispatched"
    assert body["dispatch"]["attempt"] == 0
    assert "not queued" in body["dispatch"]["detail"]
    assert uuid.UUID(body["id"]) == created_ids[0]
    assert _events(body["id"]) == ["order_created"]
    assert _order(body["id"]).status == OrderStatus.PENDING.value


def test_failed_order_redispatch_returns_to_pending(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert redis_available(), "Redis is required: run the tests in the isolated test project"
    product_id = _product(client, "DISP-FAILED")
    monkeypatch.setattr(
        service,
        "publish_order_task",
        lambda order_id, attempt: DispatchRead(status="confirmed", attempt=attempt),
    )
    order_id = client.post("/api/v1/orders", json=_order_payload(product_id)).json()["id"]
    session = SessionLocal()
    try:
        order = session.get(Order, uuid.UUID(order_id))
        assert order is not None
        order.status = OrderStatus.FAILED.value
        order.failure_reason = "Order processing failed. Use retry to dispatch it again."
        session.commit()
    finally:
        session.close()
    cache_set(DASHBOARD_SUMMARY_KEY, "{}", 30)

    response = client.post(f"/api/v1/orders/{order_id}/retry")

    assert response.status_code == 202, response.text
    body = response.json()
    assert body["status"] == "PENDING"
    assert body["failure_reason"] is None
    assert body["dispatch"] == {"status": "confirmed", "attempt": 2, "detail": None}
    assert _events(order_id)[-2:] == ["order_redispatched", "dispatch_confirmed"]
    # FAILED -> PENDING changes dashboard counts, so the cached summary is dropped.
    assert cache_get(DASHBOARD_SUMMARY_KEY) is None


@pytest.mark.parametrize("terminal", [OrderStatus.CONFIRMED, OrderStatus.REJECTED])
def test_terminal_order_cannot_be_redispatched(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, terminal: OrderStatus
) -> None:
    product_id = _product(client, f"DISP-{terminal.value}")
    published: list[int] = []
    monkeypatch.setattr(
        service,
        "publish_order_task",
        lambda order_id, attempt: (
            published.append(attempt) or DispatchRead(status="confirmed", attempt=attempt)
        ),
    )
    order_id = client.post("/api/v1/orders", json=_order_payload(product_id)).json()["id"]
    session = SessionLocal()
    try:
        order = session.get(Order, uuid.UUID(order_id))
        assert order is not None
        order.status = terminal.value
        session.commit()
    finally:
        session.close()
    events_before = _events(order_id)

    response = client.post(f"/api/v1/orders/{order_id}/retry")

    assert response.status_code == 409
    assert response.json()["code"] == "order_not_retryable"
    assert published == [1]
    assert _events(order_id) == events_before
    stored = _order(order_id)
    assert (stored.status, stored.dispatch_attempt) == (terminal.value, 1)


def test_unrelated_integrity_error_is_not_an_idempotency_conflict(
    raw_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A unique violation that is not the idempotency key must not become a 409."""
    product_id = _product(raw_client, "DISP-INTEGRITY")
    monkeypatch.setattr(
        service,
        "publish_order_task",
        lambda order_id, attempt: DispatchRead(status="confirmed", attempt=attempt),
    )
    first = raw_client.post("/api/v1/orders", json=_order_payload(product_id))
    assert first.status_code == 202
    session = SessionLocal()
    try:
        # Force the next order number to collide with the first order's.
        session.execute(text("ALTER SEQUENCE order_number_seq RESTART WITH 1"))
        session.commit()
    finally:
        session.close()

    response = raw_client.post("/api/v1/orders", json=_order_payload(product_id))

    assert response.status_code == 500
    assert response.json()["code"] == "internal_error"
    assert "Traceback" not in response.text
    assert "uq_orders" not in response.text
