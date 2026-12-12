import logging
import uuid
from collections.abc import Sequence
from decimal import Decimal

from sqlalchemy import func, or_, select, text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.api.errors import AppError
from app.api.money import quantize_money
from app.core.cache import DASHBOARD_SUMMARY_KEY, cache_delete
from app.modules.orders.fingerprint import request_fingerprint
from app.modules.orders.models import Order, OrderEvent, OrderItem, OrderStatus
from app.modules.orders.publishing import publish_order_task
from app.modules.orders.schemas import DispatchRead, OrderCreate, OrderSort, SortDirection
from app.modules.products.models import Product

DISPATCH_EVENT_STATUS = {
    "dispatch_confirmed": "confirmed",
    "dispatch_failed": "failed",
    "dispatch_uncertain": "uncertain",
}
NOT_RECORDED = "No publication result has been recorded."
IDEMPOTENCY_CONSTRAINT = "uq_orders_idempotency_key"
MAX_ORDER_TOTAL = Decimal("999999999999.99")  # NUMERIC(14,2)
LOCK_TIMEOUT = "5s"
NOT_QUEUED = "The order was saved but was not queued. Use retry to dispatch it."
NOT_RECORDED_SUFFIX = (
    " The API could not record this result, so the order history does not show it."
)

logger = logging.getLogger(__name__)

SORT_COLUMNS = {
    "created_at": Order.created_at,
    "total_amount": Order.total_amount,
    "status": Order.status,
    "order_number": Order.order_number,
    "customer_name": Order.customer_name,
}


def dispatch_for(order: Order, events: Sequence[OrderEvent]) -> DispatchRead:
    for event in reversed(list(events)):
        status = DISPATCH_EVENT_STATUS.get(event.event_type)
        if status is None:
            continue
        details = event.details if isinstance(event.details, dict) else {}
        recorded_attempt = details.get("attempt")
        if recorded_attempt is not None and recorded_attempt != order.dispatch_attempt:
            continue
        detail = details.get("detail")
        return DispatchRead(
            status=status,  # type: ignore[arg-type]
            attempt=order.dispatch_attempt,
            detail=detail if isinstance(detail, str) else None,
        )
    # No result is recorded for the current attempt. An attempt is committed before it
    # is published, so a positive attempt means a message may have been published (for
    # example, the broker answered but the result could not be written): the outcome is
    # unknown. Attempt 0 was never published.
    return DispatchRead(
        status="uncertain" if order.dispatch_attempt > 0 else "not_dispatched",
        attempt=order.dispatch_attempt,
        detail=None if order.status != OrderStatus.PENDING.value else NOT_RECORDED,
    )


def _invalidate_dashboard() -> None:
    cache_delete(DASHBOARD_SUMMARY_KEY)


def _like(term: str) -> str:
    escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def get_order(session: Session, order_id: uuid.UUID) -> Order:
    order = session.get(Order, order_id)
    if order is None:
        raise AppError(404, "order_not_found", "Order was not found.")
    return order


def list_orders(
    session: Session,
    *,
    page: int,
    page_size: int,
    search: str | None,
    status: OrderStatus | None,
    sort: OrderSort,
    direction: SortDirection,
) -> tuple[Sequence[Order], int]:
    query = select(Order)
    count_query = select(func.count()).select_from(Order)
    if status is not None:
        query = query.where(Order.status == status.value)
        count_query = count_query.where(Order.status == status.value)
    if search:
        pattern = _like(search.strip())
        predicate = or_(
            Order.order_number.ilike(pattern, escape="\\"),
            Order.customer_name.ilike(pattern, escape="\\"),
        )
        query = query.where(predicate)
        count_query = count_query.where(predicate)
    column = SORT_COLUMNS[sort]
    ordering = column.asc() if direction == "asc" else column.desc()
    total = session.scalar(count_query) or 0
    rows = session.scalars(
        query.order_by(ordering, Order.id.asc()).offset((page - 1) * page_size).limit(page_size)
    ).all()
    return rows, total


def list_events(
    session: Session, order_id: uuid.UUID, *, page: int, page_size: int
) -> tuple[Sequence[OrderEvent], int]:
    get_order(session, order_id)
    total = session.scalar(
        select(func.count()).select_from(OrderEvent).where(OrderEvent.order_id == order_id)
    )
    rows = session.scalars(
        select(OrderEvent)
        .where(OrderEvent.order_id == order_id)
        .order_by(OrderEvent.created_at.asc(), OrderEvent.id.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return rows, total or 0


def order_items(session: Session, order_id: uuid.UUID) -> Sequence[tuple[OrderItem, Product]]:
    rows = session.execute(
        select(OrderItem, Product)
        .join(Product, Product.id == OrderItem.product_id)
        .where(OrderItem.order_id == order_id)
        .order_by(Product.sku.asc())
    ).all()
    return [(item, product) for item, product in rows]


def order_events(session: Session, order_id: uuid.UUID) -> Sequence[OrderEvent]:
    return session.scalars(
        select(OrderEvent)
        .where(OrderEvent.order_id == order_id)
        .order_by(OrderEvent.created_at.asc(), OrderEvent.id.asc())
    ).all()


def _is_idempotency_race(exc: IntegrityError) -> bool:
    diag = getattr(exc.orig, "diag", None)
    return getattr(diag, "constraint_name", None) == IDEMPOTENCY_CONSTRAINT


def _load_existing(session: Session, key: uuid.UUID, fingerprint: str) -> Order:
    existing = session.scalar(select(Order).where(Order.idempotency_key == key))
    if existing is None:
        # The unique constraint fired, so the row was visible to PostgreSQL. Seeing
        # nothing now means something else is wrong; do not report a key conflict.
        raise RuntimeError("idempotency key conflict without a stored order")
    if existing.request_fingerprint != fingerprint:
        raise AppError(
            409,
            "idempotency_conflict",
            "This idempotency key was already used with a different order payload.",
        )
    return existing


def create_order(session: Session, payload: OrderCreate) -> tuple[Order, bool, DispatchRead | None]:
    """Persist a PENDING order, commit, then publish.

    Returns the order, whether this call created it, and this call's own publication
    outcome (None when an existing order was returned).
    """
    product_ids = [item.product_id for item in payload.items]
    if len(product_ids) != len(set(product_ids)):
        raise AppError(422, "duplicate_product", "An order cannot contain the same product twice.")
    customer_name = payload.customer_name.strip()
    if not customer_name:
        raise AppError(422, "validation_error", "Customer name is required.")
    fingerprint = request_fingerprint(
        customer_name,
        [(item.product_id, item.quantity) for item in payload.items],
    )
    existing = session.scalar(select(Order).where(Order.idempotency_key == payload.idempotency_key))
    if existing is not None:
        if existing.request_fingerprint != fingerprint:
            raise AppError(
                409,
                "idempotency_conflict",
                "This idempotency key was already used with a different order payload.",
            )
        return existing, False, None

    products = session.scalars(select(Product).where(Product.id.in_(product_ids))).all()
    by_id = {product.id: product for product in products}
    missing = [str(product_id) for product_id in product_ids if product_id not in by_id]
    if missing:
        raise AppError(422, "product_not_found", "One or more products were not found.", missing)
    inactive = [product.sku for product in products if not product.is_active]
    if inactive:
        raise AppError(422, "product_inactive", "Archived products cannot be ordered.", inactive)

    total = Decimal("0")
    lines: list[tuple[Product, int, Decimal]] = []
    for item in payload.items:
        product = by_id[item.product_id]
        unit_price = quantize_money(product.price)
        total += quantize_money(unit_price * item.quantity)
        lines.append((product, item.quantity, unit_price))
    total = quantize_money(total)
    if total > MAX_ORDER_TOTAL:
        raise AppError(
            422,
            "order_total_too_large",
            "The order total exceeds the largest supported amount.",
        )

    order = Order(
        idempotency_key=payload.idempotency_key,
        request_fingerprint=fingerprint,
        customer_name=customer_name,
        status=OrderStatus.PENDING.value,
        total_amount=total,
        failure_reason=None,
        dispatch_attempt=0,
        processing_attempts=0,
    )
    session.add(order)
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        if not _is_idempotency_race(exc):
            raise
        return _load_existing(session, payload.idempotency_key, fingerprint), False, None

    # Insert lines in product id order. Foreign-key checks lock products in insert
    # order, and the worker locks products in id order, so the orders cannot cross.
    for product, quantity, unit_price in sorted(lines, key=lambda line: line[0].id):
        session.add(
            OrderItem(
                order_id=order.id,
                product_id=product.id,
                quantity=quantity,
                unit_price=unit_price,
            )
        )
    session.add(
        OrderEvent(
            order_id=order.id,
            event_type="order_created",
            details={
                "customer_name": customer_name,
                "item_count": len(lines),
                "total_amount": format(total, "f"),
            },
        )
    )
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        if not _is_idempotency_race(exc):
            raise
        return _load_existing(session, payload.idempotency_key, fingerprint), False, None
    order_id = order.id
    _invalidate_dashboard()
    logger.info("order persisted", extra={"order_id": str(order_id), "order_status": order.status})
    try:
        attempt = _advance_attempt(session, order_id, redispatched=False)
    except AppError:
        # Someone else already moved the order on. Report the stored projection.
        return _reload(session, order_id), True, None
    except SQLAlchemyError:
        session.rollback()
        logger.exception(
            "dispatch attempt not advanced; nothing was published",
            extra={"order_id": str(order_id), "error_type": "database"},
        )
        current = _reload(session, order_id)
        return (
            current,
            True,
            DispatchRead(
                status="not_dispatched", attempt=current.dispatch_attempt, detail=NOT_QUEUED
            ),
        )
    outcome = _publish_and_record(session, order_id, attempt)
    return _reload(session, order_id), True, outcome


def _reload(session: Session, order_id: uuid.UUID) -> Order:
    order = session.scalar(
        select(Order).where(Order.id == order_id).execution_options(populate_existing=True)
    )
    if order is None:
        raise AppError(404, "order_not_found", "Order was not found.")
    return order


def _publish_and_record(session: Session, order_id: uuid.UUID, attempt: int) -> DispatchRead:
    """Publish an attempt that is already committed, then try to record the outcome.

    A failure to record does not change what the broker did. The caller gets the
    real outcome, with a note that the order history does not show it.
    """
    outcome = publish_order_task(order_id, attempt)
    try:
        _record_dispatch(session, order_id, outcome)
    except SQLAlchemyError:
        session.rollback()
        logger.exception(
            "dispatch result not recorded",
            extra={
                "order_id": str(order_id),
                "attempt": attempt,
                "dispatch_status": outcome.status,
                "error_type": "database",
            },
        )
        detail = (outcome.detail or "The broker accepted the message.") + NOT_RECORDED_SUFFIX
        return outcome.model_copy(update={"detail": detail})
    return outcome


def _advance_attempt(session: Session, order_id: uuid.UUID, *, redispatched: bool) -> int:
    session.execute(text(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'"))
    order = session.scalar(
        select(Order)
        .where(Order.id == order_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if order is None:
        session.rollback()
        raise AppError(404, "order_not_found", "Order was not found.")
    if order.status in {OrderStatus.CONFIRMED.value, OrderStatus.REJECTED.value}:
        session.rollback()
        raise AppError(
            409,
            "order_not_retryable",
            "Confirmed and rejected orders cannot be redispatched.",
        )
    was_failed = order.status == OrderStatus.FAILED.value
    if was_failed:
        order.status = OrderStatus.PENDING.value
        order.failure_reason = None
    elif order.status != OrderStatus.PENDING.value:
        session.rollback()
        raise AppError(409, "order_not_retryable", "This order cannot be redispatched.")
    order.dispatch_attempt += 1
    order.processing_attempts = 0
    attempt = order.dispatch_attempt
    if redispatched:
        session.add(
            OrderEvent(
                order_id=order.id,
                event_type="order_redispatched",
                details={"attempt": attempt},
            )
        )
    session.commit()
    if was_failed:
        # FAILED counts change on the dashboard.
        _invalidate_dashboard()
    return attempt


def _record_dispatch(session: Session, order_id: uuid.UUID, outcome: DispatchRead) -> None:
    event_type = {
        "confirmed": "dispatch_confirmed",
        "failed": "dispatch_failed",
        "uncertain": "dispatch_uncertain",
    }[outcome.status]
    session.execute(text(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'"))
    order = session.scalar(
        select(Order)
        .where(Order.id == order_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if order is None:
        session.rollback()
        return
    session.add(
        OrderEvent(
            order_id=order.id,
            event_type=event_type,
            details={"attempt": outcome.attempt, "detail": outcome.detail},
        )
    )
    session.commit()


def redispatch(session: Session, order_id: uuid.UUID) -> tuple[Order, DispatchRead]:
    """Start a new dispatch attempt. Returns the order and this request's own outcome."""
    try:
        attempt = _advance_attempt(session, order_id, redispatched=True)
    except SQLAlchemyError:
        session.rollback()
        logger.exception(
            "redispatch attempt not advanced; nothing was published",
            extra={"order_id": str(order_id), "error_type": "database"},
        )
        raise AppError(
            503,
            "redispatch_unavailable",
            "The order is busy or the database is unavailable. Try again.",
        ) from None
    outcome = _publish_and_record(session, order_id, attempt)
    return _reload(session, order_id), outcome
