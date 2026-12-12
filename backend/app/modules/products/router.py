import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.text import MAX_PAGE
from app.core.database import get_db
from app.modules.products import service
from app.modules.products.schemas import (
    InventoryAdjustmentCreate,
    InventoryMovementRead,
    MovementPage,
    ProductCreate,
    ProductPage,
    ProductRead,
    ProductSort,
    ProductUpdate,
    SortDirection,
    StockStatus,
)

router = APIRouter(prefix="/api/v1/products", tags=["products"])


def _read(row: object) -> ProductRead:
    from app.modules.products.models import Product

    if not isinstance(row, Product):
        raise TypeError("expected a product row")
    return ProductRead(
        id=row.id,
        sku=row.sku,
        name=row.name,
        category=row.category,
        price=row.price,
        stock_quantity=row.stock_quantity,
        stock_status=service.stock_status(row.stock_quantity),
        is_active=row.is_active,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


@router.get("/categories", response_model=list[str])
def list_categories(db: Session = Depends(get_db)) -> list[str]:
    return service.list_categories(db)


@router.get("", response_model=ProductPage)
def list_products(
    page: Annotated[int, Query(ge=1, le=MAX_PAGE)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    search: Annotated[str | None, Query(max_length=200)] = None,
    category: Annotated[str | None, Query(max_length=80)] = None,
    stock_status: StockStatus | None = None,
    include_archived: bool = False,
    sort: ProductSort = "name",
    direction: SortDirection = "asc",
    db: Session = Depends(get_db),
) -> ProductPage:
    rows, total = service.list_products(
        db,
        page=page,
        page_size=page_size,
        search=search,
        category=category,
        stock_status_filter=stock_status,
        include_archived=include_archived,
        sort=sort,
        direction=direction,
    )
    return ProductPage(
        items=[_read(row) for row in rows],
        page=page,
        page_size=page_size,
        total=total,
    )


@router.post("", response_model=ProductRead, status_code=201)
def create_product(payload: ProductCreate, db: Session = Depends(get_db)) -> ProductRead:
    return _read(service.create_product(db, payload))


@router.get("/{product_id}", response_model=ProductRead)
def get_product(product_id: uuid.UUID, db: Session = Depends(get_db)) -> ProductRead:
    return _read(service.get_product(db, product_id))


@router.patch("/{product_id}", response_model=ProductRead)
def update_product(
    product_id: uuid.UUID, payload: ProductUpdate, db: Session = Depends(get_db)
) -> ProductRead:
    return _read(service.update_product(db, product_id, payload))


@router.post("/{product_id}/archive", response_model=ProductRead)
def archive_product(product_id: uuid.UUID, db: Session = Depends(get_db)) -> ProductRead:
    return _read(service.archive_product(db, product_id))


@router.post("/{product_id}/inventory-adjustments", response_model=ProductRead)
def adjust_inventory(
    product_id: uuid.UUID,
    payload: InventoryAdjustmentCreate,
    db: Session = Depends(get_db),
) -> ProductRead:
    return _read(service.adjust_inventory(db, product_id, payload))


@router.get("/{product_id}/inventory-movements", response_model=MovementPage)
def list_movements(
    product_id: uuid.UUID,
    page: Annotated[int, Query(ge=1, le=MAX_PAGE)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    db: Session = Depends(get_db),
) -> MovementPage:
    rows, total = service.list_movements(db, product_id, page=page, page_size=page_size)
    return MovementPage(
        items=[InventoryMovementRead.model_validate(row, from_attributes=True) for row in rows],
        page=page,
        page_size=page_size,
        total=total,
    )
