import re
import uuid
from collections.abc import Sequence

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.errors import AppError
from app.api.money import quantize_money
from app.api.text import MAX_STOCK_QUANTITY
from app.core.cache import DASHBOARD_SUMMARY_KEY, cache_delete
from app.core.config import get_settings
from app.modules.inventory.models import InventoryMovement
from app.modules.products.models import Product
from app.modules.products.schemas import (
    InventoryAdjustmentCreate,
    ProductCreate,
    ProductSort,
    ProductUpdate,
    SortDirection,
    StockStatus,
)

SKU_PATTERN = re.compile(r"^[A-Z0-9][A-Z0-9-]{1,63}$")
SORT_COLUMNS = {
    "name": Product.name,
    "price": Product.price,
    "stock_quantity": Product.stock_quantity,
    "created_at": Product.created_at,
}


def normalize_sku(value: str) -> str:
    sku = value.strip().upper()
    if SKU_PATTERN.fullmatch(sku) is None:
        raise AppError(
            422,
            "invalid_sku",
            "SKU must be 2-64 characters using letters, digits, and hyphens.",
        )
    return sku


def stock_status(quantity: int) -> StockStatus:
    threshold = get_settings().low_stock_threshold
    if quantity <= 0:
        return "out_of_stock"
    if quantity <= threshold:
        return "low_stock"
    return "in_stock"


def _like(term: str) -> str:
    escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _invalidate_dashboard() -> None:
    cache_delete(DASHBOARD_SUMMARY_KEY)


def get_product(session: Session, product_id: uuid.UUID) -> Product:
    product = session.get(Product, product_id)
    if product is None:
        raise AppError(404, "product_not_found", "Product was not found.")
    return product


def list_categories(session: Session) -> list[str]:
    rows = session.scalars(select(Product.category).distinct().order_by(Product.category))
    return list(rows)


def list_products(
    session: Session,
    *,
    page: int,
    page_size: int,
    search: str | None,
    category: str | None,
    stock_status_filter: StockStatus | None,
    include_archived: bool,
    sort: ProductSort,
    direction: SortDirection,
) -> tuple[Sequence[Product], int]:
    query = select(Product)
    count_query = select(func.count()).select_from(Product)
    if not include_archived:
        query = query.where(Product.is_active.is_(True))
        count_query = count_query.where(Product.is_active.is_(True))
    if category:
        query = query.where(Product.category == category)
        count_query = count_query.where(Product.category == category)
    if search:
        pattern = _like(search.strip())
        predicate = or_(
            Product.name.ilike(pattern, escape="\\"),
            Product.sku.ilike(pattern, escape="\\"),
        )
        query = query.where(predicate)
        count_query = count_query.where(predicate)
    threshold = get_settings().low_stock_threshold
    if stock_status_filter == "out_of_stock":
        predicate = Product.stock_quantity <= 0
        query = query.where(predicate)
        count_query = count_query.where(predicate)
    elif stock_status_filter == "low_stock":
        predicate = (Product.stock_quantity > 0) & (Product.stock_quantity <= threshold)
        query = query.where(predicate)
        count_query = count_query.where(predicate)
    elif stock_status_filter == "in_stock":
        predicate = Product.stock_quantity > threshold
        query = query.where(predicate)
        count_query = count_query.where(predicate)
    column = SORT_COLUMNS[sort]
    ordering = column.asc() if direction == "asc" else column.desc()
    total = session.scalar(count_query) or 0
    rows = session.scalars(
        query.order_by(ordering, Product.id.asc()).offset((page - 1) * page_size).limit(page_size)
    ).all()
    return rows, total


def create_product(session: Session, payload: ProductCreate) -> Product:
    product = Product(
        sku=normalize_sku(payload.sku),
        name=payload.name.strip(),
        category=payload.category.strip(),
        price=quantize_money(payload.price),
        stock_quantity=payload.stock_quantity,
        is_active=True,
    )
    session.add(product)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise AppError(409, "duplicate_sku", "A product with this SKU already exists.") from None
    session.refresh(product)
    _invalidate_dashboard()
    return product


def update_product(session: Session, product_id: uuid.UUID, payload: ProductUpdate) -> Product:
    product = session.get(Product, product_id)
    if product is None:
        raise AppError(404, "product_not_found", "Product was not found.")
    changes = payload.model_dump(exclude_unset=True)
    if "sku" in changes and changes["sku"] is not None:
        product.sku = normalize_sku(changes["sku"])
    if "name" in changes and changes["name"] is not None:
        product.name = changes["name"].strip()
    if "category" in changes and changes["category"] is not None:
        product.category = changes["category"].strip()
    if "price" in changes and changes["price"] is not None:
        product.price = quantize_money(changes["price"])
    if "is_active" in changes and changes["is_active"] is not None:
        product.is_active = changes["is_active"]
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise AppError(409, "duplicate_sku", "A product with this SKU already exists.") from None
    session.refresh(product)
    _invalidate_dashboard()
    return product


def archive_product(session: Session, product_id: uuid.UUID) -> Product:
    product = session.get(Product, product_id)
    if product is None:
        raise AppError(404, "product_not_found", "Product was not found.")
    product.is_active = False
    session.commit()
    session.refresh(product)
    _invalidate_dashboard()
    return product


def adjust_inventory(
    session: Session, product_id: uuid.UUID, payload: InventoryAdjustmentCreate
) -> Product:
    if payload.quantity_delta == 0:
        raise AppError(422, "invalid_adjustment", "Quantity delta must be non-zero.")
    product = session.scalar(select(Product).where(Product.id == product_id).with_for_update())
    if product is None:
        raise AppError(404, "product_not_found", "Product was not found.")
    next_quantity = product.stock_quantity + payload.quantity_delta
    if next_quantity < 0:
        raise AppError(
            422,
            "negative_stock",
            "Inventory quantity cannot become negative.",
        )
    if next_quantity > MAX_STOCK_QUANTITY:
        raise AppError(
            422,
            "stock_limit_exceeded",
            f"Inventory quantity cannot exceed {MAX_STOCK_QUANTITY:,} units.",
        )
    product.stock_quantity = next_quantity
    session.add(
        InventoryMovement(
            product_id=product.id,
            order_id=None,
            quantity_delta=payload.quantity_delta,
            reason="manual_adjustment",
        )
    )
    session.commit()
    session.refresh(product)
    _invalidate_dashboard()
    return product


def list_movements(
    session: Session, product_id: uuid.UUID, *, page: int, page_size: int
) -> tuple[Sequence[InventoryMovement], int]:
    if session.get(Product, product_id) is None:
        raise AppError(404, "product_not_found", "Product was not found.")
    total = session.scalar(
        select(func.count())
        .select_from(InventoryMovement)
        .where(InventoryMovement.product_id == product_id)
    )
    rows = session.scalars(
        select(InventoryMovement)
        .where(InventoryMovement.product_id == product_id)
        .order_by(InventoryMovement.created_at.desc(), InventoryMovement.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return rows, total or 0
