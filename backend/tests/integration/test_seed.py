"""The demo seed runs once per database and survives ordinary edits to seeded rows."""

from datetime import UTC, datetime

from fastapi.testclient import TestClient
from sqlalchemy import func, select, text

from app.core.database import SessionLocal
from app.core.seed_history import SeedHistory
from app.modules.inventory.models import InventoryMovement
from app.modules.orders.models import Order, OrderEvent, OrderItem
from app.modules.products.models import Product
from app.scripts.demo_data import HARBOR_SKU, build_demo_dataset, stable_product_id
from app.scripts.seed import SEED_NAME, seed

HARBOR_ID = stable_product_id(HARBOR_SKU)
EXPECTED = build_demo_dataset(datetime.now(UTC))


def _counts() -> dict[str, int]:
    session = SessionLocal()
    try:
        return {
            model.__tablename__: session.scalar(select(func.count()).select_from(model)) or 0
            for model in (Product, Order, OrderItem, OrderEvent, InventoryMovement, SeedHistory)
        }
    finally:
        session.close()


def _seeded_counts() -> dict[str, int]:
    return {
        "products": len(EXPECTED.products),
        "orders": len(EXPECTED.orders),
        "order_items": sum(len(order.items) for order in EXPECTED.orders),
        "order_events": sum(len(order.events) for order in EXPECTED.orders),
        "inventory_movements": len(EXPECTED.movements),
        "seed_history": 1,
    }


def test_fresh_database_receives_the_complete_seed() -> None:
    assert seed() == "seeded"
    assert _counts() == _seeded_counts()
    session = SessionLocal()
    try:
        harbor = session.get(Product, HARBOR_ID)
        assert harbor is not None
        assert (harbor.sku, harbor.stock_quantity) == (HARBOR_SKU, 5)
        assert session.get(SeedHistory, SEED_NAME) is not None
        assert session.scalar(text("SELECT last_value FROM order_number_seq")) == 100
        newest = session.scalar(select(func.max(Order.created_at)))
        assert newest is not None and newest < datetime.now(UTC)
    finally:
        session.close()


def test_running_the_seed_twice_inserts_nothing() -> None:
    assert seed() == "seeded"
    assert seed() == "already_applied"
    assert _counts() == _seeded_counts()


def test_edited_seed_rows_do_not_trigger_a_reseed(client: TestClient) -> None:
    assert seed() == "seeded"
    harbor = f"/api/v1/products/{HARBOR_ID}"
    assert client.patch(harbor, json={"sku": "LMP-HARBOR-006"}).status_code == 200
    other_id = stable_product_id("LMP-DOCK-210")
    other = f"/api/v1/products/{other_id}"
    assert (
        client.patch(other, json={"name": "Renamed Flood Lamp", "price": "1.00"}).status_code == 200
    )
    assert (
        client.post(f"/api/v1/products/{stable_product_id('OFF-CLIP-002')}/archive").status_code
        == 200
    )
    adjusted = client.post(
        f"{harbor}/inventory-adjustments", json={"quantity_delta": 7, "reason": "received"}
    )
    assert adjusted.status_code == 200
    before = _counts()

    assert seed() == "already_applied"

    assert _counts() == before
    stored = client.get(harbor).json()
    assert (stored["sku"], stored["stock_quantity"]) == ("LMP-HARBOR-006", 12)
    assert client.get(other).json()["name"] == "Renamed Flood Lamp"
    assert client.get(other).json()["price"] == "1.00"
    archived = client.get(f"/api/v1/products/{stable_product_id('OFF-CLIP-002')}").json()
    assert archived["is_active"] is False


def test_database_seeded_before_the_marker_existed_is_recognised(client: TestClient) -> None:
    assert seed() == "seeded"
    session = SessionLocal()
    try:
        session.execute(text("DELETE FROM seed_history"))
        session.commit()
    finally:
        session.close()
    assert (
        client.patch(f"/api/v1/products/{HARBOR_ID}", json={"sku": "LMP-RENAMED-1"}).status_code
        == 200
    )

    assert seed() == "marked_existing_seed"
    assert _counts() == _seeded_counts()
    assert seed() == "already_applied"


def test_database_with_other_data_is_not_seeded(client: TestClient) -> None:
    created = client.post(
        "/api/v1/products",
        json={
            "sku": "OWN-1",
            "name": "Own product",
            "category": "Lighting",
            "price": "2.00",
            "stock_quantity": 3,
        },
    )
    assert created.status_code == 201
    assert seed() == "skipped_not_empty"
    counts = _counts()
    assert counts["products"] == 1
    assert counts["seed_history"] == 0
