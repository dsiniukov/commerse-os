import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.text import MAX_PAGE
from app.core.database import get_db
from app.modules.activity import service
from app.modules.activity.schemas import ActivityPage, ActivityRead

router = APIRouter(prefix="/api/v1/activity", tags=["activity"])


@router.get("", response_model=ActivityPage)
def list_activity(
    page: Annotated[int, Query(ge=1, le=MAX_PAGE)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    order_id: uuid.UUID | None = None,
    event_type: Annotated[str | None, Query(max_length=64)] = None,
    db: Session = Depends(get_db),
) -> ActivityPage:
    rows, total = service.list_activity(
        db,
        page=page,
        page_size=page_size,
        order_id=order_id,
        event_type=event_type,
    )
    return ActivityPage(
        items=[
            ActivityRead(
                id=event.id,
                order_id=event.order_id,
                order_number=order_number,
                event_type=event.event_type,
                details=event.details,
                created_at=event.created_at,
            )
            for event, order_number in rows
        ],
        page=page,
        page_size=page_size,
        total=total,
    )
