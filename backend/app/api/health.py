import logging
from typing import Literal

from fastapi import APIRouter, Response
from kombu import Connection
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.core.cache import redis_available
from app.core.config import get_settings
from app.core.database import SessionLocal

logger = logging.getLogger(__name__)
router = APIRouter(tags=["health"])

DependencyState = Literal["ok", "unavailable"]


class HealthLive(BaseModel):
    status: Literal["ok"]


class HealthReady(BaseModel):
    status: Literal["ok", "unavailable"]
    postgres: DependencyState
    redis: DependencyState
    rabbitmq: DependencyState


def _postgres_available() -> bool:
    session = SessionLocal()
    try:
        session.execute(text("SELECT 1"))
        return True
    except SQLAlchemyError:
        logger.warning("postgres readiness check failed", exc_info=True)
        return False
    finally:
        session.close()


def _rabbitmq_available() -> bool:
    connection = Connection(get_settings().celery_broker_url, connect_timeout=2)
    try:
        connection.connect()
        return True
    except Exception:
        logger.warning("rabbitmq readiness check failed", exc_info=True)
        return False
    finally:
        connection.release()


@router.get("/health/live", response_model=HealthLive)
def live() -> HealthLive:
    return HealthLive(status="ok")


@router.get("/health/ready", response_model=HealthReady)
def ready(response: Response) -> HealthReady:
    postgres = "ok" if _postgres_available() else "unavailable"
    redis = "ok" if redis_available() else "unavailable"
    rabbitmq = "ok" if _rabbitmq_available() else "unavailable"
    body = HealthReady(
        status="ok" if postgres == "ok" else "unavailable",
        postgres=postgres,
        redis=redis,
        rabbitmq=rabbitmq,
    )
    if body.status != "ok":
        response.status_code = 503
    return body
