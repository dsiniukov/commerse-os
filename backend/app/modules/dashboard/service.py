"""Dashboard aggregates. Redis caches the JSON for 30 seconds; PostgreSQL is authoritative."""

import json
import logging
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.money import money_str
from app.core.cache import DASHBOARD_SUMMARY_KEY, cache_get, cache_set
from app.core.config import get_settings
from app.modules.orders.models import Order, OrderStatus
from app.modules.products.models import Product
from app.modules.products.service import stock_status

logger = logging.getLogger(__name__)


def _compute(session: Session) -> dict[str, object]:
    now = datetime.now(UTC)
    start = now - timedelta(days=30)
    threshold = get_settings().low_stock_threshold
    confirmed_value = session.scalar(
        select(func.coalesce(func.sum(Order.total_amount), 0)).where(
            Order.status == OrderStatus.CONFIRMED.value,
            Order.created_at >= start,
        )
    )
    total_orders = session.scalar(
        select(func.count()).select_from(Order).where(Order.created_at >= start)
    )
    active_products = session.scalar(
        select(func.count()).select_from(Product).where(Product.is_active.is_(True))
    )
    low_stock_count = session.scalar(
        select(func.count())
        .select_from(Product)
        .where(Product.is_active.is_(True), Product.stock_quantity <= threshold)
    )
    status_rows = session.execute(
        select(Order.status, func.count()).where(Order.created_at >= start).group_by(Order.status)
    ).all()
    distribution = {status.value: 0 for status in OrderStatus}
    for status, count in status_rows:
        distribution[status] = int(count)
    day_rows = session.execute(
        select(
            func.date(Order.created_at),
            func.coalesce(func.sum(Order.total_amount), 0),
            func.count(),
        )
        .where(Order.status == OrderStatus.CONFIRMED.value, Order.created_at >= start)
        .group_by(func.date(Order.created_at))
        .order_by(func.date(Order.created_at))
    ).all()
    recent = session.scalars(select(Order).order_by(Order.created_at.desc()).limit(8)).all()
    low_products = session.scalars(
        select(Product)
        .where(Product.is_active.is_(True), Product.stock_quantity <= threshold)
        .order_by(Product.stock_quantity.asc(), Product.name.asc())
        .limit(8)
    ).all()
    return {
        "confirmed_order_value_30d": money_str(Decimal(confirmed_value or 0)),
        "total_orders_30d": int(total_orders or 0),
        "active_product_count": int(active_products or 0),
        "low_stock_product_count": int(low_stock_count or 0),
        "daily_confirmed": [
            {"date": str(day), "value": money_str(Decimal(value or 0)), "order_count": int(count)}
            for day, value, count in day_rows
        ],
        "status_distribution": distribution,
        "recent_orders": [
            {
                "id": str(order.id),
                "order_number": order.order_number,
                "customer_name": order.customer_name,
                "status": order.status,
                "total_amount": money_str(order.total_amount),
                "failure_reason": order.failure_reason,
                "created_at": order.created_at.isoformat(),
                "updated_at": order.updated_at.isoformat(),
            }
            for order in recent
        ],
        "low_stock_products": [
            {
                "id": str(product.id),
                "sku": product.sku,
                "name": product.name,
                "category": product.category,
                "price": money_str(product.price),
                "stock_quantity": product.stock_quantity,
                "stock_status": stock_status(product.stock_quantity),
                "is_active": product.is_active,
                "created_at": product.created_at.isoformat(),
                "updated_at": product.updated_at.isoformat(),
            }
            for product in low_products
        ],
    }


def get_summary(session: Session) -> dict[str, object]:
    cached = cache_get(DASHBOARD_SUMMARY_KEY)
    if cached:
        try:
            loaded = json.loads(cached)
        except json.JSONDecodeError:
            loaded = None
        if isinstance(loaded, dict):
            return loaded
    summary = _compute(session)
    cache_set(
        DASHBOARD_SUMMARY_KEY,
        json.dumps(summary),
        get_settings().dashboard_cache_ttl_seconds,
    )
    return summary
