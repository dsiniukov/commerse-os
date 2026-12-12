"""Celery entrypoint for order processing. Business rules live in the order service."""

import logging
import uuid

from celery.exceptions import SoftTimeLimitExceeded
from sqlalchemy.exc import OperationalError

from app.core.celery_app import celery_app
from app.core.database import SessionLocal
from app.modules.orders.processing import (
    apply_outcome,
    claim_attempt,
    record_exhausted_failure,
)

logger = logging.getLogger(__name__)

RETRYABLE = (OperationalError, SoftTimeLimitExceeded, TimeoutError, ConnectionError)


@celery_app.task(
    bind=True,
    name="orders.process_order",
    acks_late=True,
    reject_on_worker_lost=True,
    max_retries=3,
    soft_time_limit=20,
    time_limit=30,
)
def process_order_task(self, order_id: str, dispatch_attempt: int) -> str:
    parsed_id = uuid.UUID(order_id)
    session = SessionLocal()
    try:
        claimed = claim_attempt(session, parsed_id, dispatch_attempt)
        if claimed != "claimed":
            return claimed
        return apply_outcome(session, parsed_id, dispatch_attempt)
    except RETRYABLE as exc:
        session.rollback()
        if self.request.retries >= self.max_retries:
            record_exhausted_failure(parsed_id, dispatch_attempt)
            return "failed"
        countdown = min(2**self.request.retries, 30)
        logger.info(
            "technical retry scheduled",
            extra={
                "order_id": order_id,
                "attempt": dispatch_attempt,
                "retry_number": self.request.retries + 1,
                "error_type": type(exc).__name__,
            },
        )
        raise self.retry(exc=exc, countdown=countdown) from exc
    except Exception as exc:
        session.rollback()
        logger.exception(
            "technical retries exhausted",
            extra={
                "order_id": order_id,
                "attempt": dispatch_attempt,
                "error_type": type(exc).__name__,
            },
        )
        record_exhausted_failure(parsed_id, dispatch_attempt)
        return "failed"
    finally:
        session.close()
