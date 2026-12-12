import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.text import MAX_PAGE
from app.core.database import get_db
from app.modules.orders import service
from app.modules.orders.models import Order, OrderStatus
from app.modules.orders.schemas import (
    DispatchRead,
    OrderCreate,
    OrderEventPage,
    OrderEventRead,
    OrderItemRead,
    OrderPage,
    OrderRead,
    OrderSort,
    OrderSummary,
    SortDirection,
)

router = APIRouter(prefix="/api/v1/orders", tags=["orders"])


def _summary(order: Order) -> OrderSummary:
    return OrderSummary(
        id=order.id,
        order_number=order.order_number,
        customer_name=order.customer_name,
        status=OrderStatus(order.status),
        total_amount=order.total_amount,
        failure_reason=order.failure_reason,
        created_at=order.created_at,
        updated_at=order.updated_at,
    )


def _detail(session: Session, order: Order, outcome: DispatchRead | None = None) -> OrderRead:
    items = [
        OrderItemRead(
            id=item.id,
            product_id=item.product_id,
            sku=product.sku,
            name=product.name,
            quantity=item.quantity,
            unit_price=item.unit_price,
        )
        for item, product in service.order_items(session, order.id)
    ]
    events = [
        OrderEventRead.model_validate(event, from_attributes=True)
        for event in service.order_events(session, order.id)
    ]
    summary = _summary(order)
    return OrderRead(
        **summary.model_dump(),
        idempotency_key=order.idempotency_key,
        # A create or retry response reports that request's own publication outcome.
        dispatch=outcome if outcome is not None else service.dispatch_for(order, events),
        items=items,
        events=events,
    )


@router.get("", response_model=OrderPage)
def list_orders(
    page: Annotated[int, Query(ge=1, le=MAX_PAGE)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    search: Annotated[str | None, Query(max_length=200)] = None,
    status: OrderStatus | None = None,
    sort: OrderSort = "created_at",
    direction: SortDirection = "desc",
    db: Session = Depends(get_db),
) -> OrderPage:
    rows, total = service.list_orders(
        db,
        page=page,
        page_size=page_size,
        search=search,
        status=status,
        sort=sort,
        direction=direction,
    )
    return OrderPage(
        items=[_summary(row) for row in rows],
        page=page,
        page_size=page_size,
        total=total,
    )


@router.post("")
def create_order(payload: OrderCreate, db: Session = Depends(get_db)) -> JSONResponse:
    order, created, outcome = service.create_order(db, payload)
    body = _detail(db, order, outcome)
    return JSONResponse(
        status_code=202 if created else 200,
        content=body.model_dump(mode="json"),
    )


@router.get("/{order_id}", response_model=OrderRead)
def get_order(order_id: uuid.UUID, db: Session = Depends(get_db)) -> OrderRead:
    return _detail(db, service.get_order(db, order_id))


@router.get("/{order_id}/events", response_model=OrderEventPage)
def list_events(
    order_id: uuid.UUID,
    page: Annotated[int, Query(ge=1, le=MAX_PAGE)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    db: Session = Depends(get_db),
) -> OrderEventPage:
    rows, total = service.list_events(db, order_id, page=page, page_size=page_size)
    return OrderEventPage(
        items=[OrderEventRead.model_validate(row, from_attributes=True) for row in rows],
        page=page,
        page_size=page_size,
        total=total,
    )


@router.post("/{order_id}/retry")
def retry_order(order_id: uuid.UUID, db: Session = Depends(get_db)) -> JSONResponse:
    order, outcome = service.redispatch(db, order_id)
    body = _detail(db, order, outcome)
    return JSONResponse(status_code=202, content=body.model_dump(mode="json"))
