import uuid
from datetime import datetime

from pydantic import BaseModel


class ActivityRead(BaseModel):
    id: uuid.UUID
    order_id: uuid.UUID
    order_number: str
    event_type: str
    details: dict[str, object]
    created_at: datetime


class ActivityPage(BaseModel):
    items: list[ActivityRead]
    page: int
    page_size: int
    total: int
