import threading
import time
import uuid
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.cache import DASHBOARD_SUMMARY_KEY, cache_delete, cache_get, redis_available
from app.core.database import SessionLocal
from app.modules.orders import publishing
from app.modules.orders.publishing import publish_order_task
from app.modules.products.models import Product


def test_publish_to_closed_broker_is_bounded() -> None:
    started = time.perf_counter()
    outcome = publish_order_task(uuid.uuid4(), 1)
    elapsed = time.perf_counter() - started
    assert elapsed < 8.5
    assert outcome.status in {"failed", "uncertain"}
    assert outcome.detail
    assert "Traceback" not in outcome.detail


def test_publish_that_outlives_the_budget_is_uncertain(monkeypatch: pytest.MonkeyPatch) -> None:
    """The budget branch: a publish that never returns is reported as uncertain."""
    release = threading.Event()
    monkeypatch.setattr(publishing, "PUBLISH_BUDGET_SECONDS", 0.3)
    monkeypatch.setattr(publishing, "_send", lambda order_id, attempt: release.wait(5))
    try:
        started = time.perf_counter()
        outcome = publish_order_task(uuid.uuid4(), 3)
        elapsed = time.perf_counter() - started
    finally:
        release.set()
    assert outcome.status == "uncertain"
    assert outcome.attempt == 3
    assert 0.25 <= elapsed < 2


def _insert_product_behind_the_cache(sku: str) -> None:
    """Write directly to PostgreSQL, bypassing the service that invalidates the cache."""
    session = SessionLocal()
    try:
        session.add(
            Product(
                sku=sku, name=sku, category="Lighting", price=1, stock_quantity=1, is_active=True
            )
        )
        session.commit()
    finally:
        session.close()


def test_dashboard_cache_hit_and_redis_loss(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert redis_available(), "Redis is required: run the tests in the isolated test project"
    cache_delete(DASHBOARD_SUMMARY_KEY)
    first = client.get("/api/v1/dashboard/summary")
    assert first.status_code == 200
    baseline = first.json()["active_product_count"]
    assert cache_get(DASHBOARD_SUMMARY_KEY) is not None

    _insert_product_behind_the_cache("CACHE-HIDDEN")
    cached = client.get("/api/v1/dashboard/summary")
    # Served from Redis: the direct insert is not visible yet.
    assert cached.json()["active_product_count"] == baseline

    cache_delete(DASHBOARD_SUMMARY_KEY)
    fresh = client.get("/api/v1/dashboard/summary")
    assert fresh.json()["active_product_count"] == baseline + 1

    created = client.post(
        "/api/v1/products",
        json={
            "sku": "CACHE-1",
            "name": "Cache",
            "category": "Lighting",
            "price": "1.00",
            "stock_quantity": 1,
        },
    )
    assert created.status_code == 201
    # A write through the service invalidates the summary.
    assert cache_get(DASHBOARD_SUMMARY_KEY) is None

    monkeypatch.setattr(
        "app.core.cache.get_settings",
        lambda: SimpleNamespace(redis_url="redis://127.0.0.1:1/0", dashboard_cache_ttl_seconds=30),
    )
    still = client.get("/api/v1/dashboard/summary")
    assert still.status_code == 200
    assert still.json()["active_product_count"] == baseline + 2
    adjusted = client.post(
        f"/api/v1/products/{created.json()['id']}/inventory-adjustments",
        json={"quantity_delta": 1, "reason": "received"},
    )
    assert adjusted.status_code == 200
    monkeypatch.undo()
    cache_delete(DASHBOARD_SUMMARY_KEY)
