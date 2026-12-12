import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_serializer

from app.api.money import money_str
from app.api.text import MAX_STOCK_QUANTITY, Text64, Text80, Text200

StockStatus = Literal["in_stock", "low_stock", "out_of_stock"]
ProductSort = Literal["name", "price", "stock_quantity", "created_at"]
SortDirection = Literal["asc", "desc"]


# Prices are NUMERIC(12,2): at most 10 whole digits and 2 decimals.
class ProductCreate(BaseModel):
    sku: Text64
    name: Text200
    category: Text80
    price: Decimal = Field(ge=0, max_digits=12, decimal_places=2)
    stock_quantity: int = Field(ge=0, le=MAX_STOCK_QUANTITY)


class ProductUpdate(BaseModel):
    sku: Text64 | None = None
    name: Text200 | None = None
    category: Text80 | None = None
    price: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=2)
    is_active: bool | None = None


class ProductRead(BaseModel):
    id: uuid.UUID
    sku: str
    name: str
    category: str
    price: Decimal
    stock_quantity: int
    stock_status: StockStatus
    is_active: bool
    created_at: datetime
    updated_at: datetime

    @field_serializer("price")
    def serialize_price(self, value: Decimal) -> str:
        return money_str(value)


class ProductPage(BaseModel):
    items: list[ProductRead]
    page: int
    page_size: int
    total: int


class InventoryAdjustmentCreate(BaseModel):
    quantity_delta: int = Field(
        ge=-MAX_STOCK_QUANTITY,
        le=MAX_STOCK_QUANTITY,
        description="Non-zero signed change in units.",
    )
    reason: Text200


class InventoryMovementRead(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    order_id: uuid.UUID | None
    quantity_delta: int
    reason: str
    created_at: datetime


class MovementPage(BaseModel):
    items: list[InventoryMovementRead]
    page: int
    page_size: int
    total: int
