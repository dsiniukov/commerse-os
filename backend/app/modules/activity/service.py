import uuid
from collections.abc import Sequence

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.modules.orders.models import Order, OrderEvent


def list_activity(
    session: Session,
    *,
    page: int,
    page_size: int,
    order_id: uuid.UUID | None,
    event_type: str | None,
) -> tuple[Sequence[tuple[OrderEvent, str]], int]:
    filters = []
    if order_id is not None:
        filters.append(OrderEvent.order_id == order_id)
    if event_type:
        filters.append(OrderEvent.event_type == event_type)
    total = session.scalar(select(func.count()).select_from(OrderEvent).where(*filters)) or 0
    rows = session.execute(
        select(OrderEvent, Order.order_number)
        .join(Order, Order.id == OrderEvent.order_id)
        .where(*filters)
        .order_by(OrderEvent.created_at.desc(), OrderEvent.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return [(event, order_number) for event, order_number in rows], total
