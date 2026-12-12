from datetime import date
from decimal import Decimal

from pydantic import BaseModel, field_serializer

from app.api.money import money_str
from app.modules.orders.schemas import OrderSummary
from app.modules.products.schemas import ProductRead


class DailyConfirmed(BaseModel):
    date: date
    value: Decimal
    order_count: int

    @field_serializer("value")
    def serialize_value(self, value: Decimal) -> str:
        return money_str(value)


class DashboardSummary(BaseModel):
    confirmed_order_value_30d: Decimal
    total_orders_30d: int
    active_product_count: int
    low_stock_product_count: int
    daily_confirmed: list[DailyConfirmed]
    status_distribution: dict[str, int]
    recent_orders: list[OrderSummary]
    low_stock_products: list[ProductRead]

    @field_serializer("confirmed_order_value_30d")
    def serialize_value(self, value: Decimal) -> str:
        return money_str(value)
