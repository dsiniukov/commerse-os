"""Load the demo dataset once per database.

Completion is recorded in `seed_history`, which the API never writes, so editing,
renaming or archiving seeded products cannot make the seed run again. The whole
seed, including its marker, is one transaction under an advisory lock.
"""

import logging
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Literal

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.database import SessionLocal
from app.core.logging import configure_logging
from app.core.seed_history import SeedHistory
from app.modules.inventory.models import InventoryMovement
from app.modules.orders.models import Order, OrderEvent, OrderItem
from app.modules.products.models import Product
from app.scripts.demo_data import HARBOR_SKU, build_demo_dataset, stable_product_id

logger = logging.getLogger(__name__)

SEED_NAME = "demo_dataset_v1"
# Any constant works; it only has to be the same for every init container.
SEED_LOCK_KEY = 0x636F6D6D  # "comm"
# Product ids are fixed uuid5 values and the API cannot change an id. A database
# seeded before seed_history existed is recognised by this row.
LEGACY_ANCHOR_ID = stable_product_id(HARBOR_SKU)

SeedResult = Literal["seeded", "already_applied", "marked_existing_seed", "skipped_not_empty"]


def seed(session_factory: Callable[[], Session] = SessionLocal) -> SeedResult:
    configure_logging()
    session = session_factory()
    try:
        session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": SEED_LOCK_KEY})
        if session.get(SeedHistory, SEED_NAME) is not None:
            session.commit()
            logger.info("demo seed already applied")
            return "already_applied"
        if session.get(Product, LEGACY_ANCHOR_ID) is not None:
            session.add(SeedHistory(name=SEED_NAME))
            session.commit()
            logger.info("demo seed found without a marker; marker recorded, nothing inserted")
            return "marked_existing_seed"
        has_data = (
            session.scalar(select(Product.id).limit(1)) is not None
            or session.scalar(select(Order.id).limit(1)) is not None
        )
        if has_data:
            session.commit()
            logger.warning("database already has products or orders; demo seed not applied")
            return "skipped_not_empty"
        now = datetime.now(UTC)
        dataset = build_demo_dataset(now)
        for product in dataset.products:
            session.add(
                Product(
                    id=product.id,
                    sku=product.sku,
                    name=product.name,
                    category=product.category,
                    price=product.price,
                    stock_quantity=product.stock_quantity,
                    is_active=True,
                    created_at=now,
                    updated_at=now,
                )
            )
        session.flush()
        for order in dataset.orders:
            session.add(
                Order(
                    id=order.id,
                    order_number=order.order_number,
                    idempotency_key=order.idempotency_key,
                    request_fingerprint=order.request_fingerprint,
                    customer_name=order.customer_name,
                    status=order.status,
                    total_amount=order.total_amount,
                    failure_reason=order.failure_reason,
                    dispatch_attempt=0,
                    processing_attempts=0,
                    created_at=order.created_at,
                    updated_at=order.created_at,
                )
            )
        session.flush()
        for order in dataset.orders:
            for item in order.items:
                session.add(
                    OrderItem(
                        id=item.id,
                        order_id=order.id,
                        product_id=item.product_id,
                        quantity=item.quantity,
                        unit_price=item.unit_price,
                    )
                )
            for event in order.events:
                session.add(
                    OrderEvent(
                        id=event.id,
                        order_id=order.id,
                        event_type=event.event_type,
                        details=event.details,
                        created_at=event.created_at,
                    )
                )
        for movement in dataset.movements:
            session.add(
                InventoryMovement(
                    id=movement.id,
                    product_id=movement.product_id,
                    order_id=movement.order_id,
                    quantity_delta=movement.quantity_delta,
                    reason=movement.reason,
                    created_at=movement.created_at,
                )
            )
        session.execute(
            text("SELECT setval('order_number_seq', :next_value)"),
            {"next_value": len(dataset.orders)},
        )
        session.add(SeedHistory(name=SEED_NAME))
        session.commit()
        logger.info(
            "seeded %s products and %s orders",
            len(dataset.products),
            len(dataset.orders),
        )
        return "seeded"
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


if __name__ == "__main__":
    seed()
