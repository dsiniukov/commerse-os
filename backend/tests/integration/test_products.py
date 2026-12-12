from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.core.database import SessionLocal
from app.modules.inventory.models import InventoryMovement
from app.modules.products.models import Product


def _product(client: TestClient, sku: str = "TEST-LAMP-1", stock: int = 5) -> dict[str, object]:
    response = client.post(
        "/api/v1/products",
        json={
            "sku": sku,
            "name": "Test Lamp",
            "category": "Lighting",
            "price": "12.50",
            "stock_quantity": stock,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_create_get_and_decimal_price(client: TestClient) -> None:
    created = _product(client, "abc-12")
    assert created["sku"] == "ABC-12"
    assert created["price"] == "12.50"
    fetched = client.get(f"/api/v1/products/{created['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["name"] == "Test Lamp"


def test_duplicate_sku_is_rejected(client: TestClient) -> None:
    _product(client, "DUP-1")
    response = client.post(
        "/api/v1/products",
        json={
            "sku": "dup-1",
            "name": "Other",
            "category": "Hardware",
            "price": "1.00",
            "stock_quantity": 1,
        },
    )
    assert response.status_code == 409
    assert response.json()["code"] == "duplicate_sku"


def test_invalid_product_is_rejected(client: TestClient) -> None:
    response = client.post(
        "/api/v1/products",
        json={
            "sku": "BAD",
            "name": "Bad",
            "category": "Hardware",
            "price": "-1.00",
            "stock_quantity": 1,
        },
    )
    assert response.status_code == 422
    assert response.json()["code"] == "validation_error"


def test_filter_search_and_pagination(client: TestClient) -> None:
    _product(client, "PAGE-1", stock=0)
    _product(client, "PAGE-2", stock=3)
    _product(client, "PAGE-3", stock=20)
    listed = client.get("/api/v1/products", params={"page_size": 2, "sort": "name"})
    assert listed.status_code == 200
    body = listed.json()
    assert body["total"] == 3
    assert len(body["items"]) == 2
    found = client.get("/api/v1/products", params={"search": "page-2"})
    assert [item["sku"] for item in found.json()["items"]] == ["PAGE-2"]
    low = client.get("/api/v1/products", params={"stock_status": "low_stock"})
    assert [item["sku"] for item in low.json()["items"]] == ["PAGE-2"]
    categories = client.get("/api/v1/products/categories")
    assert categories.json() == ["Lighting"]


def test_update_and_archive(client: TestClient) -> None:
    created = _product(client)
    updated = client.patch(
        f"/api/v1/products/{created['id']}",
        json={"name": "Renamed Lamp", "price": "13.00"},
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Renamed Lamp"
    assert updated.json()["price"] == "13.00"
    archived = client.post(f"/api/v1/products/{created['id']}/archive")
    assert archived.json()["is_active"] is False
    hidden = client.get("/api/v1/products")
    assert hidden.json()["total"] == 0


def test_inventory_adjustment_is_atomic(client: TestClient) -> None:
    created = _product(client, stock=4)
    increased = client.post(
        f"/api/v1/products/{created['id']}/inventory-adjustments",
        json={"quantity_delta": 2, "reason": "received"},
    )
    assert increased.status_code == 200
    assert increased.json()["stock_quantity"] == 6
    decreased = client.post(
        f"/api/v1/products/{created['id']}/inventory-adjustments",
        json={"quantity_delta": -1, "reason": "damaged"},
    )
    assert decreased.json()["stock_quantity"] == 5
    movements = client.get(f"/api/v1/products/{created['id']}/inventory-movements")
    assert movements.status_code == 200
    deltas = [item["quantity_delta"] for item in movements.json()["items"]]
    assert deltas == [-1, 2]
    assert {item["reason"] for item in movements.json()["items"]} == {"manual_adjustment"}
    rejected = client.post(
        f"/api/v1/products/{created['id']}/inventory-adjustments",
        json={"quantity_delta": -9, "reason": "too many"},
    )
    assert rejected.status_code == 422
    assert rejected.json()["code"] == "negative_stock"
    assert client.get(f"/api/v1/products/{created['id']}").json()["stock_quantity"] == 5
    session = SessionLocal()
    try:
        count = session.scalar(
            select(func.count())
            .select_from(InventoryMovement)
            .where(InventoryMovement.product_id == created["id"])
        )
    finally:
        session.close()
    assert count == 2


def test_failed_transaction_rolls_back_stock() -> None:
    session = SessionLocal()
    try:
        product = Product(
            sku="ROLL-1",
            name="Rollback",
            category="Hardware",
            price=Decimal("1.00"),
            stock_quantity=4,
            is_active=True,
        )
        session.add(product)
        session.commit()
        product_id = product.id
        locked = session.scalar(select(Product).where(Product.id == product_id).with_for_update())
        assert locked is not None
        locked.stock_quantity = 1
        session.add(
            InventoryMovement(
                product_id=product_id,
                quantity_delta=-3,
                reason="manual_adjustment",
            )
        )
        session.flush()
        session.add(
            Product(
                sku="ROLL-1",
                name="Duplicate",
                category="Hardware",
                price=Decimal("1.00"),
                stock_quantity=1,
                is_active=True,
            )
        )
        with pytest.raises(IntegrityError):
            session.commit()
        session.rollback()
    finally:
        session.close()
    check = SessionLocal()
    try:
        stored = check.scalar(select(Product).where(Product.sku == "ROLL-1"))
        assert stored is not None
        assert stored.stock_quantity == 4
        movements = check.scalar(
            select(func.count())
            .select_from(InventoryMovement)
            .where(InventoryMovement.product_id == stored.id)
        )
        assert movements == 0
    finally:
        check.close()
