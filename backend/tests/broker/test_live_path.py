"""Live path through the isolated Compose stack. Not the demo database."""

import os
import time
import uuid

import httpx
import pytest

API = os.environ.get("BROKER_API_URL", "")
pytestmark = pytest.mark.skipif(not API, reason="BROKER_API_URL is not set")


def _product(client: httpx.Client, sku: str, price: str, stock: int) -> str:
    response = client.post(
        "/api/v1/products",
        json={
            "sku": sku,
            "name": sku,
            "category": "Broker",
            "price": price,
            "stock_quantity": stock,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _wait(client: httpx.Client, order_id: str, status: str) -> dict:
    deadline = time.monotonic() + 20
    last = ""
    while time.monotonic() < deadline:
        response = client.get(f"/api/v1/orders/{order_id}")
        assert response.status_code == 200
        body = response.json()
        last = body["status"]
        if last == status:
            return body
        time.sleep(0.25)
    raise AssertionError(f"expected {status}, last status was {last}")


def test_order_travels_through_rabbitmq_and_a_worker() -> None:
    with httpx.Client(base_url=API, timeout=10) as client:
        lamp = _product(client, f"BRK-LAMP-{uuid.uuid4().hex[:8]}", "10.00", 8)
        cord = _product(client, f"BRK-CORD-{uuid.uuid4().hex[:8]}", "3.50", 8)
        created = client.post(
            "/api/v1/orders",
            json={
                "idempotency_key": str(uuid.uuid4()),
                "customer_name": "Broker Path",
                "items": [
                    {"product_id": lamp, "quantity": 2},
                    {"product_id": cord, "quantity": 4},
                ],
            },
        )
        assert created.status_code == 202, created.text
        assert created.json()["dispatch"]["status"] == "confirmed"
        finished = _wait(client, created.json()["id"], "CONFIRMED")
        assert finished["total_amount"] == "34.00"
        assert client.get(f"/api/v1/products/{lamp}").json()["stock_quantity"] == 6
        movements = client.get(f"/api/v1/products/{lamp}/inventory-movements").json()["items"]
        assert [row["quantity_delta"] for row in movements if row["quantity_delta"] < 0] == [-2]
