import uuid

from fastapi.testclient import TestClient


def _product(client: TestClient, sku: str, price: str, stock: int = 10) -> str:
    response = client.post(
        "/api/v1/products",
        json={
            "sku": sku,
            "name": sku,
            "category": "Lighting",
            "price": price,
            "stock_quantity": stock,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_order_total_is_server_authoritative_and_pending(client: TestClient) -> None:
    lamp = _product(client, "ORD-LAMP", "10.00")
    cord = _product(client, "ORD-CORD", "3.50")
    key = str(uuid.uuid4())
    response = client.post(
        "/api/v1/orders",
        json={
            "idempotency_key": key,
            "customer_name": "  Northwind Supply ",
            "items": [
                {"product_id": lamp, "quantity": 2},
                {"product_id": cord, "quantity": 4},
            ],
        },
    )
    assert response.status_code == 202, response.text
    body = response.json()
    assert body["status"] == "PENDING"
    assert body["total_amount"] == "34.00"
    assert body["customer_name"] == "Northwind Supply"
    assert body["dispatch"]["status"] in {"failed", "uncertain"}
    assert {item["unit_price"] for item in body["items"]} == {"10.00", "3.50"}
    assert body["events"][0]["event_type"] == "order_created"
    stock = client.get(f"/api/v1/products/{lamp}").json()["stock_quantity"]
    assert stock == 10


def test_idempotency_replay_and_conflict(client: TestClient) -> None:
    product_id = _product(client, "ORD-ONE", "5.00")
    key = str(uuid.uuid4())
    payload = {
        "idempotency_key": key,
        "customer_name": "Blue Harbor Trading",
        "items": [{"product_id": product_id, "quantity": 1}],
    }
    first = client.post("/api/v1/orders", json=payload)
    second = client.post("/api/v1/orders", json=payload)
    assert first.status_code == 202
    assert second.status_code == 200
    assert second.json()["id"] == first.json()["id"]
    conflict = client.post(
        "/api/v1/orders",
        json={
            "idempotency_key": key,
            "customer_name": "Blue Harbor Trading",
            "items": [{"product_id": product_id, "quantity": 2}],
        },
    )
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "idempotency_conflict"
    listed = client.get("/api/v1/orders")
    assert listed.json()["total"] == 1


def test_duplicate_product_line_is_rejected(client: TestClient) -> None:
    product_id = _product(client, "ORD-DUP", "2.00")
    response = client.post(
        "/api/v1/orders",
        json={
            "idempotency_key": str(uuid.uuid4()),
            "customer_name": "Cedar and Co. Wholesale",
            "items": [
                {"product_id": product_id, "quantity": 1},
                {"product_id": product_id, "quantity": 2},
            ],
        },
    )
    assert response.status_code == 422
    assert response.json()["code"] == "duplicate_product"


def test_archived_product_cannot_be_ordered(client: TestClient) -> None:
    product_id = _product(client, "ORD-ARCH", "2.00")
    assert client.post(f"/api/v1/products/{product_id}/archive").status_code == 200
    response = client.post(
        "/api/v1/orders",
        json={
            "idempotency_key": str(uuid.uuid4()),
            "customer_name": "Pinetop Industrial",
            "items": [{"product_id": product_id, "quantity": 1}],
        },
    )
    assert response.status_code == 422
    assert response.json()["code"] == "product_inactive"
