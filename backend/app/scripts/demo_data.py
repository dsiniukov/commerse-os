"""Deterministic demo catalog and historical orders.

Historical rows are already in their final status. Stock on each product is the
quantity after those orders, so loading the dataset does not deduct inventory again.
"""

import random
import uuid
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from app.modules.orders.fingerprint import request_fingerprint

HARBOR_SKU = "LMP-HARBOR-005"
NAMESPACE = uuid.UUID("6f9c2c3e-9a1b-4d5e-8f70-1a2b3c4d5e6f")
MONEY = Decimal("0.01")
CONFIRMED_ORDERS = 80
REJECTED_ORDERS = 20

# sku, name, category, price, initial stock
CATALOG: tuple[tuple[str, str, str, str, int], ...] = (
    ("LMP-HARBOR-005", "Harbor Signal Lamp", "Lighting", "42.00", 5),
    ("LMP-DOCK-210", "Dockside Flood Lamp", "Lighting", "128.00", 80),
    ("LMP-AISLE-014", "Aisle Beacon", "Lighting", "36.50", 120),
    ("LMP-BAY-330", "Loading Bay Highbay", "Lighting", "210.00", 60),
    ("LMP-BULK-118", "Bulkhead Luminaire", "Lighting", "74.25", 90),
    ("LMP-EXIT-044", "Exit Sign LED", "Lighting", "32.00", 55),
    ("LMP-TUBE-116", "LED Tube 4ft", "Lighting", "8.90", 240),
    ("LMP-EMRG-061", "Emergency Driver", "Lighting", "54.00", 28),
    ("LMP-SENS-090", "Motion Sensor", "Lighting", "17.80", 72),
    ("HDW-BOLT-001", "Zinc Hex Bolt M8", "Hardware", "0.35", 2),
    ("HDW-NUT-220", "Lock Nut M8", "Hardware", "0.18", 400),
    ("HDW-WSHR-221", "Flat Washer M8", "Hardware", "0.08", 500),
    ("HDW-ANCH-410", "Sleeve Anchor", "Hardware", "1.45", 150),
    ("HDW-HINGE-512", "Warehouse Hinge", "Hardware", "6.90", 70),
    ("HDW-CASTER-88", "Pallet Caster", "Hardware", "24.00", 40),
    ("HDW-STRAP-300", "Ratchet Strap", "Hardware", "12.75", 95),
    ("HDW-BIN-150", "Parts Bin", "Hardware", "4.60", 180),
    ("HDW-SEAL-077", "Tamper Seal", "Hardware", "0.22", 1000),
    ("HDW-LOCK-404", "Cam Lock", "Hardware", "8.15", 88),
    ("PKG-VOID-000", "Void Fill Roll", "Packaging", "18.00", 0),
    ("PKG-MAIL-100", "Mailer Box Medium", "Packaging", "1.20", 300),
    ("PKG-TAPE-240", "Packing Tape Clear", "Packaging", "3.40", 200),
    ("PKG-WRAP-015", "Stretch Wrap", "Packaging", "22.50", 110),
    ("PKG-LBL-333", "Shipping Label Roll", "Packaging", "9.75", 160),
    ("PKG-CRATE-019", "Export Crate", "Packaging", "48.00", 25),
    ("PKG-POLY-070", "Poly Mailer", "Packaging", "0.42", 800),
    ("PKG-EDGE-025", "Edge Protector", "Packaging", "0.95", 320),
    ("PKG-PAL-001", "Pallet Wrap Core", "Packaging", "27.00", 36),
    ("SAF-TAPE-000", "Hazard Floor Tape", "Safety", "7.10", 0),
    ("SAF-VEST-200", "Hi-Vis Vest", "Safety", "14.00", 85),
    ("SAF-GLOVE-110", "Grip Gloves", "Safety", "6.25", 140),
    ("SAF-GLASS-050", "Safety Glasses", "Safety", "4.80", 180),
    ("SAF-CONE-075", "Traffic Cone", "Safety", "11.50", 50),
    ("SAF-SIGN-090", "Wet Floor Sign", "Safety", "16.00", 35),
    ("SAF-HELM-015", "Bump Cap", "Safety", "18.50", 42),
    ("SAF-EAR-030", "Ear Plugs Box", "Safety", "5.25", 210),
    ("SAF-KIT-500", "First Aid Kit", "Safety", "29.00", 40),
    ("OFF-CLIP-002", "Binder Clip Box", "Office", "2.15", 3),
    ("OFF-NOTE-500", "Notepad Pack", "Office", "5.60", 90),
    ("OFF-PEN-120", "Gel Pen Box", "Office", "8.40", 130),
    ("OFF-FILE-220", "Archive Box", "Office", "3.90", 75),
    ("OFF-LABEL-018", "Shelf Label", "Office", "1.10", 220),
    ("OFF-STAMP-007", "Received Stamp", "Office", "6.00", 45),
    ("OFF-ENV-400", "Envelope Box", "Office", "11.00", 70),
    ("OFF-TRAY-055", "Desk Tray", "Office", "9.30", 48),
    ("OFF-CALC-013", "Desktop Calculator", "Office", "13.50", 58),
    ("ELC-FUSE-003", "Blade Fuse 10A", "Electronics", "0.55", 4),
    ("ELC-SCAN-700", "Handheld Scanner", "Electronics", "189.00", 30),
    ("ELC-SCALE-640", "Bench Scale", "Electronics", "240.00", 18),
    ("ELC-CABLE-050", "USB-C Cable", "Electronics", "4.25", 260),
    ("ELC-BATT-009", "AA Battery Pack", "Electronics", "7.80", 150),
    ("ELC-RELAY-212", "Control Relay", "Electronics", "19.40", 64),
    ("ELC-AP-220", "Access Point", "Electronics", "96.00", 22),
    ("ELC-SWCH-008", "Network Switch 8-port", "Electronics", "72.00", 16),
    ("ELC-ADPT-044", "Power Adapter 24V", "Electronics", "21.00", 66),
)

CUSTOMERS: tuple[str, ...] = (
    "Northwind Supply",
    "Blue Harbor Trading",
    "Cedar and Co. Wholesale",
    "Lumen Field Goods",
    "Pinetop Industrial",
    "Marlow Packing Co.",
    "Westline Safety",
    "Orchard Street Office",
    "Kestrel Components",
    "Brightwharf Lighting",
    "Sable Hardware",
    "Rowan Fulfillment",
    "Glassford Retail Supply",
    "Copperline Electrical",
    "Hale Yard Services",
    "Morrow and Pine",
)


def _stable_id(kind: str, key: str) -> uuid.UUID:
    return uuid.uuid5(NAMESPACE, f"{kind}:{key}")


def stable_product_id(sku: str) -> uuid.UUID:
    """The fixed id a catalog product gets. It does not change if the SKU is edited."""
    return _stable_id("product", sku)


@dataclass(frozen=True)
class DemoProduct:
    id: uuid.UUID
    sku: str
    name: str
    category: str
    price: Decimal
    initial_stock: int
    stock_quantity: int


@dataclass(frozen=True)
class DemoOrderItem:
    id: uuid.UUID
    order_id: uuid.UUID
    product_id: uuid.UUID
    sku: str
    quantity: int
    unit_price: Decimal


@dataclass(frozen=True)
class DemoEvent:
    id: uuid.UUID
    order_id: uuid.UUID
    event_type: str
    details: dict[str, object]
    created_at: datetime


@dataclass(frozen=True)
class DemoOrder:
    id: uuid.UUID
    order_number: str
    idempotency_key: uuid.UUID
    request_fingerprint: str
    customer_name: str
    status: str
    total_amount: Decimal
    failure_reason: str | None
    created_at: datetime
    items: tuple[DemoOrderItem, ...]
    events: tuple[DemoEvent, ...]


@dataclass(frozen=True)
class DemoMovement:
    id: uuid.UUID
    product_id: uuid.UUID
    order_id: uuid.UUID
    quantity_delta: int
    reason: str
    created_at: datetime


@dataclass(frozen=True)
class DemoDataset:
    products: tuple[DemoProduct, ...]
    orders: tuple[DemoOrder, ...]
    movements: tuple[DemoMovement, ...]


def _money(value: Decimal) -> Decimal:
    return value.quantize(MONEY, rounding=ROUND_HALF_UP)


def _catalog_products() -> list[DemoProduct]:
    products: list[DemoProduct] = []
    for sku, name, category, price, stock in CATALOG:
        products.append(
            DemoProduct(
                id=_stable_id("product", sku),
                sku=sku,
                name=name,
                category=category,
                price=Decimal(price),
                initial_stock=stock,
                stock_quantity=stock,
            )
        )
    return products


def _order_shell(
    index: int,
    customer_name: str,
    status: str,
    total: Decimal,
    failure_reason: str | None,
    created_at: datetime,
    items: tuple[DemoOrderItem, ...],
    outcome_details: dict[str, object],
) -> DemoOrder:
    order_number = f"ORD-{index + 1:06d}"
    order_id = _stable_id("order", order_number)
    fingerprint = request_fingerprint(
        customer_name,
        [(item.product_id, item.quantity) for item in items],
    )
    created = DemoEvent(
        id=_stable_id("event", f"{order_number}:order_created"),
        order_id=order_id,
        event_type="order_created",
        details={"customer_name": customer_name, "item_count": len(items)},
        created_at=created_at,
    )
    outcome_type = "order_confirmed" if status == "CONFIRMED" else "order_rejected"
    outcome = DemoEvent(
        id=_stable_id("event", f"{order_number}:{outcome_type}"),
        order_id=order_id,
        event_type=outcome_type,
        details=outcome_details,
        created_at=created_at + timedelta(seconds=1),
    )
    return DemoOrder(
        id=order_id,
        order_number=order_number,
        idempotency_key=_stable_id("idem", order_number),
        request_fingerprint=fingerprint,
        customer_name=customer_name,
        status=status,
        total_amount=total,
        failure_reason=failure_reason,
        created_at=created_at,
        items=tuple(replace(item, order_id=order_id) for item in items),
        events=(created, outcome),
    )


def build_demo_dataset(now: datetime) -> DemoDataset:
    if now.tzinfo is None:
        raise ValueError("demo timestamps must be timezone-aware")
    rng = random.Random(42)
    products = _catalog_products()
    running = {product.sku: product.initial_stock for product in products}
    ample = [product for product in products if product.initial_stock > 5]
    scarce = [
        product for product in products if product.initial_stock <= 5 and product.sku != HARBOR_SKU
    ]
    # History covers the 30 days before today. The latest possible stamp is
    # yesterday at 17:59 (plus one second for the outcome event), so no seeded row is
    # ever dated after the moment of seeding.
    day_zero = now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=30)
    orders: list[DemoOrder] = []
    movements: list[DemoMovement] = []

    def stamp(index: int) -> datetime:
        return day_zero + timedelta(
            days=index % 30,
            hours=rng.randrange(8, 18),
            minutes=rng.randrange(0, 60),
        )

    created = 0
    attempts = 0
    while created < CONFIRMED_ORDERS:
        attempts += 1
        if attempts > 5000:
            raise RuntimeError("could not place confirmed demo orders without negative stock")
        chosen = rng.sample(ample, rng.randint(1, 3))
        proposal: list[tuple[DemoProduct, int]] = []
        fits = True
        for product in chosen:
            quantity = rng.randint(1, 2)
            if running[product.sku] < quantity:
                fits = False
                break
            proposal.append((product, quantity))
        if not fits:
            continue
        for product, quantity in proposal:
            running[product.sku] -= quantity
        customer = CUSTOMERS[created % len(CUSTOMERS)]
        created_at = stamp(created)
        order_number = f"ORD-{created + 1:06d}"
        order_id = _stable_id("order", order_number)
        items: list[DemoOrderItem] = []
        total = Decimal("0.00")
        for product, quantity in proposal:
            line_total = _money(product.price * quantity)
            total += line_total
            items.append(
                DemoOrderItem(
                    id=_stable_id("item", f"{order_number}:{product.sku}"),
                    order_id=order_id,
                    product_id=product.id,
                    sku=product.sku,
                    quantity=quantity,
                    unit_price=product.price,
                )
            )
            movements.append(
                DemoMovement(
                    id=_stable_id("movement", f"{order_number}:{product.sku}"),
                    product_id=product.id,
                    order_id=order_id,
                    quantity_delta=-quantity,
                    reason="order_confirmed",
                    created_at=created_at,
                )
            )
        orders.append(
            _order_shell(
                created,
                customer,
                "CONFIRMED",
                _money(total),
                None,
                created_at,
                tuple(items),
                {"total_amount": str(_money(total))},
            )
        )
        created += 1

    for offset in range(REJECTED_ORDERS):
        index = CONFIRMED_ORDERS + offset
        product = scarce[offset % len(scarce)]
        available = running[product.sku]
        quantity = available + 5
        customer = CUSTOMERS[index % len(CUSTOMERS)]
        created_at = stamp(index)
        order_number = f"ORD-{index + 1:06d}"
        reason = (
            f"Insufficient stock for {product.sku} (requested {quantity}, available {available})"
        )
        item = DemoOrderItem(
            id=_stable_id("item", f"{order_number}:{product.sku}"),
            order_id=_stable_id("order", order_number),
            product_id=product.id,
            sku=product.sku,
            quantity=quantity,
            unit_price=product.price,
        )
        orders.append(
            _order_shell(
                index,
                customer,
                "REJECTED",
                _money(product.price * quantity),
                reason,
                created_at,
                (item,),
                {"failure_reason": reason},
            )
        )

    if any(quantity < 0 for quantity in running.values()):
        raise RuntimeError("demo dataset produced negative stock")
    if running[HARBOR_SKU] != 5:
        raise RuntimeError("Harbor Signal Lamp stock must stay at 5")

    final_products = tuple(
        replace(product, stock_quantity=running[product.sku]) for product in products
    )
    return DemoDataset(
        products=final_products,
        orders=tuple(orders),
        movements=tuple(movements),
    )
