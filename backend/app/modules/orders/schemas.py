import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_serializer

from app.api.money import money_str
from app.api.text import MAX_ORDER_LINE_QUANTITY, MAX_ORDER_LINES, Text120
from app.modules.orders.models import OrderStatus

OrderSort = Literal["created_at", "total_amount", "status", "order_number", "customer_name"]
SortDirection = Literal["asc", "desc"]
DispatchStatus = Literal["confirmed", "failed", "uncertain", "not_dispatched"]


class OrderItemCreate(BaseModel):
    product_id: uuid.UUID
    quantity: int = Field(ge=1, le=MAX_ORDER_LINE_QUANTITY)


class OrderCreate(BaseModel):
    idempotency_key: uuid.UUID
    customer_name: Text120
    items: list[OrderItemCreate] = Field(min_length=1, max_length=MAX_ORDER_LINES)


class DispatchRead(BaseModel):
    status: DispatchStatus
    attempt: int
    detail: str | None = None


class OrderItemRead(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    sku: str
    name: str
    quantity: int
    unit_price: Decimal

    @field_serializer("unit_price")
    def serialize_unit_price(self, value: Decimal) -> str:
        return money_str(value)


class OrderEventRead(BaseModel):
    id: uuid.UUID
    event_type: str
    details: dict[str, object]
    created_at: datetime


class OrderSummary(BaseModel):
    id: uuid.UUID
    order_number: str
    customer_name: str
    status: OrderStatus
    total_amount: Decimal
    failure_reason: str | None
    created_at: datetime
    updated_at: datetime

    @field_serializer("total_amount")
    def serialize_total(self, value: Decimal) -> str:
        return money_str(value)


class OrderRead(OrderSummary):
    idempotency_key: uuid.UUID
    dispatch: DispatchRead
    items: list[OrderItemRead]
    events: list[OrderEventRead]


class OrderPage(BaseModel):
    items: list[OrderSummary]
    page: int
    page_size: int
    total: int


class OrderEventPage(BaseModel):
    items: list[OrderEventRead]
    page: int
    page_size: int
    total: int
