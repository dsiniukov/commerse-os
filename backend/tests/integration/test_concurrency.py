import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.api.errors import AppError
from app.core.database import SessionLocal
from app.modules.orders.fingerprint import request_fingerprint
from app.modules.orders.models import Order, OrderStatus
from app.modules.orders.schemas import OrderCreate, OrderItemCreate
from app.modules.orders.service import create_order


def test_concurrent_identical_creates_insert_one_order(client: TestClient) -> None:
    created = client.post(
        "/api/v1/products",
        json={
            "sku": "RACE-1",
            "name": "Race Lamp",
            "category": "Lighting",
            "price": "8.00",
            "stock_quantity": 5,
        },
    )
    assert created.status_code == 201
    product_id = uuid.UUID(created.json()["id"])
    key = uuid.uuid4()
    payload = OrderCreate(
        idempotency_key=key,
        customer_name="Race Customer",
        items=[OrderItemCreate(product_id=product_id, quantity=1)],
    )

    # Both threads leave the barrier together. Whether both pass the "key exists?" check
    # before either commits depends on timing, so the unique-violation branch itself is
    # forced by test_create_that_loses_the_key_race_returns_the_winner below.
    barrier = threading.Barrier(2)

    def submit() -> uuid.UUID:
        session = SessionLocal()
        try:
            barrier.wait(timeout=10)
            order, _created, _outcome = create_order(session, payload)
            return order.id
        except AppError:
            session.rollback()
            raise
        finally:
            session.close()

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _index: submit(), range(2)))

    assert results[0] == results[1]
    session = SessionLocal()
    try:
        count = session.scalar(
            select(func.count()).select_from(Order).where(Order.idempotency_key == key)
        )
    finally:
        session.close()
    assert count == 1


def _wait_for_lock_wait(session: Session, timeout_seconds: float = 10.0) -> None:
    """Wait until another backend is blocked on a lock. A condition, not a sleep."""
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        waiting = session.scalar(
            text(
                "SELECT count(*) FROM pg_stat_activity "
                "WHERE datname = current_database() AND wait_event_type = 'Lock' "
                "AND pid <> pg_backend_pid()"
            )
        )
        if waiting:
            return
        time.sleep(0.05)
    raise AssertionError("create_order never blocked on the idempotency key")


@pytest.mark.parametrize("same_payload", [True, False], ids=["same-payload", "other-payload"])
def test_create_that_loses_the_key_race_returns_the_winner(
    client: TestClient, same_payload: bool
) -> None:
    """Forces the unique-constraint branch instead of relying on thread timing.

    A separate session inserts the same key and holds its transaction open. The create
    passes its "key exists?" check, then blocks on the unique index. When the holder
    commits, the create gets the unique violation and must return the winner's order
    (same payload) or a 409 (different payload), never a second order or a 500.
    """
    created = client.post(
        "/api/v1/products",
        json={
            "sku": f"RACE-{'SAME' if same_payload else 'OTHER'}",
            "name": "Race Lamp",
            "category": "Lighting",
            "price": "8.00",
            "stock_quantity": 5,
        },
    )
    assert created.status_code == 201
    product_id = uuid.UUID(created.json()["id"])
    key = uuid.uuid4()
    holder_name = "Race Customer" if same_payload else "Another Customer"

    holder = SessionLocal()
    watcher = SessionLocal()
    try:
        winner = Order(
            idempotency_key=key,
            request_fingerprint=request_fingerprint(holder_name, [(product_id, 1)]),
            customer_name=holder_name,
            status=OrderStatus.PENDING.value,
            total_amount=Decimal("8.00"),
            failure_reason=None,
            dispatch_attempt=0,
            processing_attempts=0,
        )
        holder.add(winner)
        holder.flush()
        winner_id = winner.id

        def submit() -> tuple[uuid.UUID, bool]:
            session = SessionLocal()
            try:
                payload = OrderCreate(
                    idempotency_key=key,
                    customer_name="Race Customer",
                    items=[OrderItemCreate(product_id=product_id, quantity=1)],
                )
                order, was_created, _outcome = create_order(session, payload)
                return order.id, was_created
            finally:
                session.rollback()
                session.close()

        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(submit)
            _wait_for_lock_wait(watcher)
            holder.commit()
            if same_payload:
                assert future.result(timeout=10) == (winner_id, False)
            else:
                with pytest.raises(AppError) as conflict:
                    future.result(timeout=10)
                assert conflict.value.status_code == 409
    finally:
        holder.rollback()
        holder.close()
        watcher.close()

    session = SessionLocal()
    try:
        count = session.scalar(
            select(func.count()).select_from(Order).where(Order.idempotency_key == key)
        )
    finally:
        session.close()
    assert count == 1
