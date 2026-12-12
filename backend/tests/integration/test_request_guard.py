"""Cross-site and DNS-rebinding protection for the unauthenticated local API."""

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.core.database import SessionLocal
from app.main import app
from app.modules.products.models import Product

PRODUCT = {
    "sku": "GUARD-1",
    "name": "Guard Lamp",
    "category": "Lighting",
    "price": "1.00",
    "stock_quantity": 1,
}


def _product_count() -> int:
    session = SessionLocal()
    try:
        return session.scalar(select(func.count()).select_from(Product)) or 0
    finally:
        session.close()


def test_unexpected_host_is_rejected() -> None:
    with TestClient(app, base_url="http://attacker.example:3000") as client:
        response = client.get("/api/v1/products")
        assert response.status_code == 400
        assert response.json()["code"] == "invalid_host"
        assert client.post("/api/v1/products", json=PRODUCT).status_code == 400
    assert _product_count() == 0


def test_allowed_hosts_are_served() -> None:
    for base_url in ("http://localhost:8000", "http://127.0.0.1:3000", "http://api:8000"):
        with TestClient(app, base_url=base_url) as client:
            assert client.get("/health/live").status_code == 200


def test_cross_site_browser_writes_are_rejected(client: TestClient) -> None:
    created = client.post("/api/v1/products", json=PRODUCT)
    assert created.status_code == 201
    archive = f"/api/v1/products/{created.json()['id']}/archive"

    blocked = client.post(archive, headers={"Sec-Fetch-Site": "cross-site"})
    assert blocked.status_code == 403
    assert blocked.json()["code"] == "cross_site_request"
    # Another port on localhost is "same-site" to a browser; still not same-origin.
    assert client.post(archive, headers={"Sec-Fetch-Site": "same-site"}).status_code == 403
    assert client.post(archive, headers={"Origin": "http://localhost:5555"}).status_code == 403
    assert client.post(archive, headers={"Origin": "null"}).status_code == 403
    assert client.get(f"/api/v1/products/{created.json()['id']}").json()["is_active"] is True

    # Reads stay available to any page; the browser's same-origin policy hides them.
    assert (
        client.get("/api/v1/products", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 200
    )


def test_same_origin_browser_writes_are_allowed(client: TestClient) -> None:
    headers = {"Sec-Fetch-Site": "same-origin", "Origin": "http://localhost"}
    response = client.post("/api/v1/products", json=PRODUCT, headers=headers)
    assert response.status_code == 201, response.text
