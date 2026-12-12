"""Transactional order processing. The Celery task is a thin wrapper around this service."""

import logging
import time
import uuid

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.cache import DASHBOARD_SUMMARY_KEY, cache_delete
from app.modules.inventory.models import InventoryMovement
from app.modules.orders.models import Order, OrderEvent, OrderItem, OrderStatus
from app.modules.products.models import Product

logger = logging.getLogger(__name__)

MAX_PROCESSING_ATTEMPTS = 4
SAFE_FAILURE = "Order processing failed. Use retry to dispatch it again."


def _lock_order(session: Session, order_id: uuid.UUID) -> Order | None:
    session.execute(text("SET LOCAL lock_timeout = '5s'"))
    return session.scalar(
        select(Order)
        .where(Order.id == order_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _invalidate() -> None:
    cache_delete(DASHBOARD_SUMMARY_KEY)


def claim_attempt(session: Session, order_id: uuid.UUID, attempt: int) -> str:
    """Commit the attempt count before inventory work so a crash cannot loop forever."""
    order = _lock_order(session, order_id)
    if order is None:
        session.rollback()
        logger.info("processing skipped", extra={"order_id": str(order_id), "reason": "missing"})
        return "missing"
    if order.status in {OrderStatus.CONFIRMED.value, OrderStatus.REJECTED.value}:
        session.rollback()
        logger.info(
            "duplicate or stale task skipped",
            extra={"order_id": str(order_id), "order_status": order.status, "attempt": attempt},
        )
        return "terminal"
    if order.status != OrderStatus.PENDING.value or order.dispatch_attempt != attempt:
        session.rollback()
        logger.info(
            "stale task skipped",
            extra={
                "order_id": str(order_id),
                "order_status": order.status,
                "attempt": attempt,
                "current_attempt": order.dispatch_attempt,
            },
        )
        return "stale"
    if order.processing_attempts >= MAX_PROCESSING_ATTEMPTS:
        order.status = OrderStatus.FAILED.value
        order.failure_reason = SAFE_FAILURE
        session.add(
            OrderEvent(
                order_id=order.id,
                event_type="order_failed",
                details={"attempt": attempt, "detail": SAFE_FAILURE},
            )
        )
        session.commit()
        _invalidate()
        logger.info(
            "technical retries exhausted",
            extra={"order_id": str(order_id), "attempt": attempt},
        )
        return "exhausted"
    order.processing_attempts += 1
    current = order.processing_attempts
    session.commit()
    logger.info(
        "processing started",
        extra={"order_id": str(order_id), "attempt": attempt, "retry_number": current},
    )
    return "claimed"


def apply_outcome(session: Session, order_id: uuid.UUID, attempt: int) -> str:
    started = time.perf_counter()
    order = _lock_order(session, order_id)
    if (
        order is None
        or order.status != OrderStatus.PENDING.value
        or order.dispatch_attempt != attempt
    ):
        session.rollback()
        return "stale"
    items = session.scalars(select(OrderItem).where(OrderItem.order_id == order.id)).all()
    product_ids = sorted({item.product_id for item in items})
    products = session.scalars(
        select(Product)
        .where(Product.id.in_(product_ids))
        .order_by(Product.id.asc())
        .with_for_update()
        .execution_options(populate_existing=True)
    ).all()
    by_id = {product.id: product for product in products}
    problems: list[str] = []
    for item in items:
        product = by_id.get(item.product_id)
        if product is None:
            problems.append(f"{item.product_id} is no longer available")
            continue
        if not product.is_active:
            problems.append(f"{product.sku} is archived")
        elif product.stock_quantity < item.quantity:
            problems.append(
                f"Insufficient stock for {product.sku} "
                f"(requested {item.quantity}, available {product.stock_quantity})"
            )
    if problems:
        reason = "; ".join(problems)
        order.status = OrderStatus.REJECTED.value
        order.failure_reason = reason
        session.add(
            OrderEvent(
                order_id=order.id,
                event_type="order_rejected",
                details={"attempt": attempt, "failure_reason": reason},
            )
        )
        session.commit()
        _invalidate()
        logger.info(
            "order rejected",
            extra={
                "order_id": str(order_id),
                "attempt": attempt,
                "order_status": order.status,
                "processing_duration_ms": int((time.perf_counter() - started) * 1000),
            },
        )
        return "rejected"
    for item in items:
        product = by_id[item.product_id]
        product.stock_quantity -= item.quantity
        session.add(
            InventoryMovement(
                product_id=product.id,
                order_id=order.id,
                quantity_delta=-item.quantity,
                reason="order_confirmed",
            )
        )
    order.status = OrderStatus.CONFIRMED.value
    order.failure_reason = None
    session.add(
        OrderEvent(
            order_id=order.id,
            event_type="order_confirmed",
            details={"attempt": attempt, "total_amount": format(order.total_amount, "f")},
        )
    )
    session.commit()
    _invalidate()
    logger.info(
        "order confirmed",
        extra={
            "order_id": str(order_id),
            "attempt": attempt,
            "order_status": order.status,
            "processing_duration_ms": int((time.perf_counter() - started) * 1000),
        },
    )
    return "confirmed"


def record_exhausted_failure(order_id: uuid.UUID, attempt: int) -> None:
    from app.core.database import SessionLocal

    session = SessionLocal()
    try:
        order = _lock_order(session, order_id)
        if (
            order is None
            or order.status != OrderStatus.PENDING.value
            or order.dispatch_attempt != attempt
        ):
            session.rollback()
            logger.info(
                "stale failure ignored",
                extra={"order_id": str(order_id), "attempt": attempt},
            )
            return
        order.status = OrderStatus.FAILED.value
        order.failure_reason = SAFE_FAILURE
        session.add(
            OrderEvent(
                order_id=order.id,
                event_type="order_failed",
                details={"attempt": attempt, "detail": SAFE_FAILURE},
            )
        )
        session.commit()
        _invalidate()
        logger.info(
            "technical retries exhausted",
            extra={"order_id": str(order_id), "attempt": attempt},
        )
    except Exception:
        session.rollback()
        logger.exception(
            "could not record technical failure",
            extra={"order_id": str(order_id), "attempt": attempt, "error_type": "database"},
        )
    finally:
        session.close()
