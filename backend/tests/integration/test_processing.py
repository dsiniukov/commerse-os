import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.database import SessionLocal
from app.modules.inventory.models import InventoryMovement
from app.modules.orders.models import Order, OrderEvent, OrderItem, OrderStatus
from app.modules.orders.processing import (
    MAX_PROCESSING_ATTEMPTS,
    SAFE_FAILURE,
    apply_outcome,
    claim_attempt,
    record_exhausted_failure,
)
from app.modules.products.models import Product


def _seed(stock_a: int = 5, stock_b: int = 5) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID]:
    session = SessionLocal()
    try:
        first = Product(
            sku=f"PROC-A-{uuid.uuid4().hex[:8]}",
            name="A",
            category="Lighting",
            price=Decimal("10.00"),
            stock_quantity=stock_a,
            is_active=True,
        )
        second = Product(
            sku=f"PROC-B-{uuid.uuid4().hex[:8]}",
            name="B",
            category="Lighting",
            price=Decimal("3.50"),
            stock_quantity=stock_b,
            is_active=True,
        )
        session.add_all([first, second])
        session.flush()
        order = Order(
            order_number=f"ORD-{uuid.uuid4().hex[:8]}",
            idempotency_key=uuid.uuid4(),
            request_fingerprint="fingerprint",
            customer_name="Processing Customer",
            status=OrderStatus.PENDING.value,
            total_amount=Decimal("34.00"),
            dispatch_attempt=1,
            processing_attempts=0,
        )
        session.add(order)
        session.flush()
        session.add_all(
            [
                OrderItem(
                    order_id=order.id,
                    product_id=first.id,
                    quantity=2,
                    unit_price=Decimal("10.00"),
                ),
                OrderItem(
                    order_id=order.id,
                    product_id=second.id,
                    quantity=4,
                    unit_price=Decimal("3.50"),
                ),
            ]
        )
        session.commit()
        return order.id, first.id, second.id
    finally:
        session.close()


def test_confirms_multi_item_order_once() -> None:
    order_id, first_id, second_id = _seed()
    session = SessionLocal()
    try:
        assert claim_attempt(session, order_id, 1) == "claimed"
        assert apply_outcome(session, order_id, 1) == "confirmed"
    finally:
        session.close()
    check = SessionLocal()
    try:
        order = check.get(Order, order_id)
        assert order is not None
        assert order.status == OrderStatus.CONFIRMED.value
        assert order.total_amount == Decimal("34.00")
        assert check.get(Product, first_id).stock_quantity == 3
        assert check.get(Product, second_id).stock_quantity == 1
        movements = check.scalars(
            select(InventoryMovement).where(InventoryMovement.order_id == order_id)
        ).all()
        assert sorted(item.quantity_delta for item in movements) == [-4, -2]
        assert claim_attempt(check, order_id, 1) == "terminal"
        events = check.scalars(
            select(OrderEvent).where(
                OrderEvent.order_id == order_id, OrderEvent.event_type == "order_confirmed"
            )
        ).all()
        assert len(events) == 1
        assert len(movements) == 2
    finally:
        check.close()


def test_rejects_without_partial_deduction() -> None:
    order_id, first_id, second_id = _seed(stock_a=1, stock_b=5)
    session = SessionLocal()
    try:
        assert claim_attempt(session, order_id, 1) == "claimed"
        assert apply_outcome(session, order_id, 1) == "rejected"
    finally:
        session.close()
    check = SessionLocal()
    try:
        order = check.get(Order, order_id)
        assert order is not None
        assert order.status == OrderStatus.REJECTED.value
        assert "Insufficient stock" in (order.failure_reason or "")
        assert check.get(Product, first_id).stock_quantity == 1
        assert check.get(Product, second_id).stock_quantity == 5
        count = check.scalar(
            select(func.count())
            .select_from(InventoryMovement)
            .where(InventoryMovement.order_id == order_id)
        )
        assert count == 0
    finally:
        check.close()


def test_duplicate_delivery_does_not_deduct_twice() -> None:
    order_id, first_id, _second_id = _seed()
    first = SessionLocal()
    second = SessionLocal()
    try:
        assert claim_attempt(first, order_id, 1) == "claimed"
        assert apply_outcome(first, order_id, 1) == "confirmed"
        assert claim_attempt(second, order_id, 1) == "terminal"
    finally:
        first.close()
        second.close()
    check = SessionLocal()
    try:
        assert check.get(Product, first_id).stock_quantity == 3
    finally:
        check.close()


def _outcome_rows(order_id: uuid.UUID) -> tuple[str, str | None, list[int], dict[str, int]]:
    check = SessionLocal()
    try:
        order = check.get(Order, order_id)
        assert order is not None
        deltas = sorted(
            check.scalars(
                select(InventoryMovement.quantity_delta).where(
                    InventoryMovement.order_id == order_id
                )
            ).all()
        )
        events: dict[str, int] = {}
        for event_type in check.scalars(
            select(OrderEvent.event_type).where(OrderEvent.order_id == order_id)
        ):
            events[event_type] = events.get(event_type, 0) + 1
        return order.status, order.failure_reason, deltas, events
    finally:
        check.close()


def _stock(*product_ids: uuid.UUID) -> tuple[int, ...]:
    check = SessionLocal()
    try:
        return tuple(check.get(Product, product_id).stock_quantity for product_id in product_ids)
    finally:
        check.close()


def _race_two_workers_with_a_stale_order(order_id: uuid.UUID) -> tuple[str, str, str]:
    """Two deliveries of the same attempt, where the second worker holds a stale Order.

    Both workers claim the attempt. The second session then keeps a strong reference
    to the PENDING Order it loaded, as a long-lived worker session would. SQLAlchemy's
    identity map holds objects weakly, so without this reference the object would be
    freed and reloaded fresh, and the test could not see the bug it guards against.
    The first worker confirms; the second worker then locks the row again.
    """
    first = SessionLocal()
    second = SessionLocal()
    try:
        assert claim_attempt(first, order_id, 1) == "claimed"
        assert claim_attempt(second, order_id, 1) == "claimed"
        held = second.get(Order, order_id)
        assert held is not None
        assert held.status == OrderStatus.PENDING.value
        first_result = apply_outcome(first, order_id, 1)
        second_result = apply_outcome(second, order_id, 1)
        # The reference really was held across both transactions.
        assert held in second
        return first_result, second_result, held.status
    finally:
        first.close()
        second.close()


def test_second_apply_after_confirm_does_not_deduct_again() -> None:
    """Ample stock: a stale second worker must not deduct a second time."""
    order_id, first_id, second_id = _seed(stock_a=10, stock_b=10)
    results = _race_two_workers_with_a_stale_order(order_id)
    # Business invariants first, so a regression reports what went wrong.
    assert _stock(first_id, second_id) == (8, 6), "stock was deducted twice"
    status, failure_reason, deltas, events = _outcome_rows(order_id)
    assert deltas == [-4, -2], "duplicate inventory movements"
    assert events.get("order_confirmed") == 1, "duplicate confirmation events"
    assert status == OrderStatus.CONFIRMED.value
    assert failure_reason is None
    assert "order_rejected" not in events
    # The second lock query refreshed the held object instead of trusting it.
    assert results == ("confirmed", "stale", OrderStatus.CONFIRMED.value)


def test_stale_worker_cannot_reject_a_confirmed_order() -> None:
    """Exactly enough stock: a stale second worker must not overwrite CONFIRMED."""
    order_id, first_id, second_id = _seed(stock_a=2, stock_b=4)
    results = _race_two_workers_with_a_stale_order(order_id)
    status, failure_reason, deltas, events = _outcome_rows(order_id)
    assert status == OrderStatus.CONFIRMED.value, "a confirmed order was overwritten"
    assert failure_reason is None
    assert "order_rejected" not in events, "a rejection was recorded after confirmation"
    assert events.get("order_confirmed") == 1
    assert _stock(first_id, second_id) == (0, 0)
    assert deltas == [-4, -2]
    assert results == ("confirmed", "stale", OrderStatus.CONFIRMED.value)


def test_exhausted_technical_retries_mark_the_order_failed() -> None:
    order_id, first_id, second_id = _seed()
    session = SessionLocal()
    try:
        order = session.get(Order, order_id)
        assert order is not None
        order.processing_attempts = MAX_PROCESSING_ATTEMPTS
        session.commit()
        assert claim_attempt(session, order_id, 1) == "exhausted"
    finally:
        session.close()
    status, failure_reason, deltas, events = _outcome_rows(order_id)
    assert status == OrderStatus.FAILED.value
    assert failure_reason == SAFE_FAILURE
    assert deltas == []
    assert events.get("order_failed") == 1
    assert _stock(first_id, second_id) == (5, 5)


def test_manual_adjustment_and_processing_never_oversell() -> None:
    """An adjustment holding the product lock forces processing to wait and re-read."""
    order_id, first_id, second_id = _seed(stock_a=5, stock_b=5)
    adjuster = SessionLocal()
    try:
        product = adjuster.scalar(select(Product).where(Product.id == first_id).with_for_update())
        assert product is not None
        worker = SessionLocal()
        try:
            assert claim_attempt(worker, order_id, 1) == "claimed"
        finally:
            worker.close()

        def process() -> str:
            session = SessionLocal()
            try:
                return apply_outcome(session, order_id, 1)
            finally:
                session.close()

        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(process)
            _wait_for_lock_wait(adjuster)
            # The worker is blocked on the product row. Sell 4 of the 5 units manually.
            product.stock_quantity -= 4
            adjuster.add(
                InventoryMovement(
                    product_id=first_id,
                    order_id=None,
                    quantity_delta=-4,
                    reason="manual_adjustment",
                )
            )
            adjuster.commit()
            result = pending.result(timeout=15)
    finally:
        adjuster.close()
    assert result == "rejected"
    assert _stock(first_id, second_id) == (1, 5)
    status, failure_reason, deltas, events = _outcome_rows(order_id)
    assert status == OrderStatus.REJECTED.value
    assert "Insufficient stock" in (failure_reason or "")
    assert deltas == []
    assert events.get("order_rejected") == 1


def _wait_for_lock_wait(session: Session, timeout_seconds: float = 10.0) -> None:
    """Wait until another backend is blocked on a row lock. A condition, not a sleep."""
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
    raise AssertionError("the worker never blocked on the product lock")


def test_stale_failure_does_not_overwrite_confirmed_order() -> None:
    order_id, _first_id, _second_id = _seed()
    session = SessionLocal()
    try:
        assert claim_attempt(session, order_id, 1) == "claimed"
        assert apply_outcome(session, order_id, 1) == "confirmed"
    finally:
        session.close()
    record_exhausted_failure(order_id, 1)
    status, failure_reason, _deltas, events = _outcome_rows(order_id)
    assert status == OrderStatus.CONFIRMED.value
    assert failure_reason is None
    assert "order_failed" not in events


def test_competing_orders_do_not_oversell() -> None:
    session = SessionLocal()
    try:
        product = Product(
            sku=f"RACE-{uuid.uuid4().hex[:8]}",
            name="Race",
            category="Hardware",
            price=Decimal("2.00"),
            stock_quantity=5,
            is_active=True,
        )
        session.add(product)
        session.flush()
        orders = []
        for _ in range(2):
            order = Order(
                order_number=f"ORD-{uuid.uuid4().hex[:8]}",
                idempotency_key=uuid.uuid4(),
                request_fingerprint="fingerprint",
                customer_name="Race",
                status=OrderStatus.PENDING.value,
                total_amount=Decimal("6.00"),
                dispatch_attempt=1,
                processing_attempts=0,
            )
            session.add(order)
            session.flush()
            session.add(
                OrderItem(
                    order_id=order.id,
                    product_id=product.id,
                    quantity=3,
                    unit_price=Decimal("2.00"),
                )
            )
            orders.append(order.id)
        product_id = product.id
        session.commit()
    finally:
        session.close()

    def run(order_id: uuid.UUID) -> str:
        worker = SessionLocal()
        try:
            assert claim_attempt(worker, order_id, 1) == "claimed"
            return apply_outcome(worker, order_id, 1)
        finally:
            worker.close()

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(run, orders))
    assert sorted(results) == ["confirmed", "rejected"]
    check = SessionLocal()
    try:
        stored = check.get(Product, product_id)
        assert stored is not None
        assert stored.stock_quantity == 2
    finally:
        check.close()


def test_rollback_leaves_stock_unchanged() -> None:
    order_id, first_id, second_id = _seed()
    session = SessionLocal()
    try:
        assert claim_attempt(session, order_id, 1) == "claimed"
        order = session.scalar(select(Order).where(Order.id == order_id).with_for_update())
        assert order is not None
        product = session.get(Product, first_id)
        assert product is not None
        product.stock_quantity -= 2
        session.add(
            InventoryMovement(
                product_id=first_id,
                order_id=order_id,
                quantity_delta=-2,
                reason="order_confirmed",
            )
        )
        session.flush()
        session.rollback()
    finally:
        session.close()
    check = SessionLocal()
    try:
        assert check.get(Product, first_id).stock_quantity == 5
        assert check.get(Product, second_id).stock_quantity == 5
        assert check.get(Order, order_id).status == OrderStatus.PENDING.value
        count = check.scalar(
            select(func.count())
            .select_from(InventoryMovement)
            .where(InventoryMovement.order_id == order_id)
        )
        assert count == 0
    finally:
        check.close()
