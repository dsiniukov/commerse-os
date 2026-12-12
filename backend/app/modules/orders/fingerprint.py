import hashlib
import uuid


def request_fingerprint(customer_name: str, items: list[tuple[uuid.UUID, int]]) -> str:
    """Stable hash of the normalized create-order payload."""
    normalized_name = customer_name.strip().lower()
    parts = [
        f"{product_id}:{quantity}"
        for product_id, quantity in sorted(items, key=lambda item: str(item[0]))
    ]
    payload = f"{normalized_name}|{';'.join(parts)}"
    return hashlib.sha256(payload.encode()).hexdigest()
