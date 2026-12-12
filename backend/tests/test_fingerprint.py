import uuid

from app.modules.orders.fingerprint import request_fingerprint


def test_fingerprint_ignores_item_order_and_customer_case() -> None:
    first = uuid.UUID("11111111-1111-1111-1111-111111111111")
    second = uuid.UUID("22222222-2222-2222-2222-222222222222")
    left = request_fingerprint("  Northwind Supply ", [(second, 2), (first, 1)])
    right = request_fingerprint("northwind supply", [(first, 1), (second, 2)])
    assert left == right


def test_fingerprint_changes_when_quantity_changes() -> None:
    product_id = uuid.UUID("11111111-1111-1111-1111-111111111111")
    original = request_fingerprint("Northwind Supply", [(product_id, 1)])
    changed = request_fingerprint("Northwind Supply", [(product_id, 2)])
    assert original != changed
