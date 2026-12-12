import uuid

from fastapi.testclient import TestClient


def test_activity_lists_order_events_with_order_number(client: TestClient) -> None:
    created = client.post(
        "/api/v1/products",
        json={
            "sku": "ACT-LAMP",
            "name": "Activity Lamp",
            "category": "Lighting",
            "price": "10.00",
            "stock_quantity": 5,
        },
    )
    assert created.status_code == 201, created.text
    product_id = created.json()["id"]
    order = client.post(
        "/api/v1/orders",
        json={
            "idempotency_key": str(uuid.uuid4()),
            "customer_name": "Activity Buyer",
            "items": [{"product_id": product_id, "quantity": 1}],
        },
    )
    assert order.status_code == 202, order.text
    order_id = order.json()["id"]
    order_number = order.json()["order_number"]

    listed = client.get("/api/v1/activity", params={"order_id": order_id})
    assert listed.status_code == 200, listed.text
    body = listed.json()
    assert body["total"] >= 1
    created_events = [item for item in body["items"] if item["event_type"] == "order_created"]
    assert len(created_events) == 1
    assert created_events[0]["order_number"] == order_number

    filtered = client.get(
        "/api/v1/activity",
        params={"order_id": order_id, "event_type": "order_confirmed"},
    )
    assert filtered.status_code == 200
    assert filtered.json()["total"] == 0
