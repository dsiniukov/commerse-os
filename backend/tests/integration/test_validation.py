"""Invalid client input is a 422 in the error envelope, and nothing is written.

These are the cases the audit reproduced as plain-text 500 responses.
"""

import json
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.core.database import SessionLocal
from app.modules.orders.models import Order
from app.modules.products.models import Product

INT4_MAX = 2_147_483_647


def _count(model: type) -> int:
    session = SessionLocal()
    try:
        return session.scalar(select(func.count()).select_from(model)) or 0
    finally:
        session.close()


def _product(client: TestClient, sku: str, price: str = "10.00", stock: int = 10) -> str:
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


def _assert_validation_error(response, code: str = "validation_error") -> None:  # noqa: ANN001
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["code"] == code
    assert isinstance(body["message"], str) and body["message"]
    assert "Traceback" not in response.text


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/products?search=%00",
        "/api/v1/products?category=%00",
        "/api/v1/orders?search=%00",
        "/api/v1/activity?event_type=%00",
        "/api/v1/products?search=lamp%00x",
    ],
)
def test_nul_in_query_parameters_is_rejected(client: TestClient, path: str) -> None:
    _assert_validation_error(client.get(path))


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/products",
        "/api/v1/orders",
        "/api/v1/activity",
        f"/api/v1/products/{uuid.uuid4()}/inventory-movements",
        f"/api/v1/orders/{uuid.uuid4()}/events",
    ],
)
@pytest.mark.parametrize("page", ["100001", "1000000000000000000000000000000"])
def test_page_beyond_the_cap_is_rejected(client: TestClient, path: str, page: str) -> None:
    # Without the cap, a page past bigint reached PostgreSQL as a numeric OFFSET: a 500.
    _assert_validation_error(client.get(path, params={"page": page}))


def test_lone_surrogate_in_json_is_a_validation_error(client: TestClient) -> None:
    # A JSON escape for half a UTF-16 pair. Echoing it back unescaped broke the 422.
    product_id = _product(client, "VAL-SURROGATE")
    payload = {
        "idempotency_key": str(uuid.uuid4()),
        "customer_name": "SURROGATE",
        "items": [{"product_id": product_id, "quantity": 1}],
    }
    body = json.dumps(payload).replace('"SURROGATE"', '"\\ud800"')
    response = client.post(
        "/api/v1/orders", content=body, headers={"Content-Type": "application/json"}
    )
    _assert_validation_error(response)
    assert "\\ud800" in response.text
    assert _count(Order) == 0


@pytest.mark.parametrize(
    "overrides",
    [
        {"name": "Lamp\u0000"},
        {"name": "   "},
        {"category": "\t"},
        {"category": "Light\ning"},
        {"stock_quantity": INT4_MAX + 1},
        {"stock_quantity": 1_000_000_001},
        {"stock_quantity": -1},
        {"price": "10000000000.00"},
        {"price": "1.001"},
        {"price": "NaN"},
    ],
)
def test_invalid_product_input_is_rejected(client: TestClient, overrides: dict) -> None:
    payload = {
        "sku": "VAL-1",
        "name": "Valid",
        "category": "Lighting",
        "price": "1.00",
        "stock_quantity": 1,
    }
    payload.update(overrides)
    _assert_validation_error(client.post("/api/v1/products", json=payload))
    assert _count(Product) == 0


def test_product_text_is_trimmed(client: TestClient) -> None:
    response = client.post(
        "/api/v1/products",
        json={
            "sku": " val-2 ",
            "name": "  Desk Lamp  ",
            "category": " Lighting ",
            "price": "9999999999.99",
            "stock_quantity": 1_000_000_000,
        },
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert (body["sku"], body["name"], body["category"]) == ("VAL-2", "Desk Lamp", "Lighting")
    assert body["price"] == "9999999999.99"


def test_inventory_adjustment_bounds(client: TestClient) -> None:
    product_id = _product(client, "VAL-ADJ", stock=999_999_999)
    path = f"/api/v1/products/{product_id}/inventory-adjustments"
    _assert_validation_error(client.post(path, json={"quantity_delta": INT4_MAX, "reason": "x"}))
    _assert_validation_error(client.post(path, json={"quantity_delta": 1, "reason": "  "}))
    _assert_validation_error(
        client.post(path, json={"quantity_delta": 2, "reason": "received"}),
        code="stock_limit_exceeded",
    )
    _assert_validation_error(
        client.post(path, json={"quantity_delta": -1_000_000_000, "reason": "count"}),
        code="negative_stock",
    )
    stored = client.get(f"/api/v1/products/{product_id}").json()
    assert stored["stock_quantity"] == 999_999_999
    movements = client.get(f"/api/v1/products/{product_id}/inventory-movements").json()
    assert movements["total"] == 0


@pytest.mark.parametrize(
    "overrides",
    [
        {"customer_name": "Northwind\u0000"},
        {"customer_name": "   "},
        {"quantity": INT4_MAX + 1},
        {"quantity": 1_000_001},
        {"quantity": 0},
    ],
)
def test_invalid_order_input_is_rejected(client: TestClient, overrides: dict) -> None:
    product_id = _product(client, "VAL-ORD")
    quantity = overrides.pop("quantity", 1)
    payload = {
        "idempotency_key": str(uuid.uuid4()),
        "customer_name": "Northwind",
        "items": [{"product_id": product_id, "quantity": quantity}],
    }
    payload.update(overrides)
    _assert_validation_error(client.post("/api/v1/orders", json=payload))
    assert _count(Order) == 0


def test_order_line_count_is_bounded(client: TestClient) -> None:
    product_id = _product(client, "VAL-LINES")
    payload = {
        "idempotency_key": str(uuid.uuid4()),
        "customer_name": "Northwind",
        "items": [{"product_id": product_id, "quantity": 1}] * 101,
    }
    _assert_validation_error(client.post("/api/v1/orders", json=payload))
    assert _count(Order) == 0


def test_order_total_above_numeric_precision_is_rejected(client: TestClient) -> None:
    product_id = _product(client, "VAL-TOTAL", price="9999999999.99")
    payload = {
        "idempotency_key": str(uuid.uuid4()),
        "customer_name": "Northwind",
        "items": [{"product_id": product_id, "quantity": 1_000}],
    }
    _assert_validation_error(client.post("/api/v1/orders", json=payload), "order_total_too_large")
    assert _count(Order) == 0


def test_unknown_route_uses_the_error_envelope(client: TestClient) -> None:
    response = client.get("/api/v1/nothing-here")
    assert response.status_code == 404
    assert response.json()["code"] == "not_found"


def test_request_body_is_limited(client: TestClient) -> None:
    response = client.post(
        "/api/v1/products",
        content=b"{" + b" " * (1_048_576 + 10) + b"}",
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 413
    assert response.json()["code"] == "request_too_large"
    assert _count(Product) == 0


def test_streamed_request_body_is_limited(client: TestClient) -> None:
    def chunks():  # noqa: ANN202
        yield b"{"
        for _ in range(20):
            yield b" " * 65_536
        yield b"}"

    response = client.post(
        "/api/v1/products", content=chunks(), headers={"content-type": "application/json"}
    )
    assert response.status_code == 413
    assert response.json()["code"] == "request_too_large"
    assert _count(Product) == 0
