"""Publish an order-processing task after the order transaction has committed."""

import logging
import socket
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeout

from kombu.exceptions import OperationalError

from app.modules.orders.schemas import DispatchRead

logger = logging.getLogger(__name__)

PUBLISH_BUDGET_SECONDS = 8
# Passed with each publish. Celery forwards it to py-amqp's basic_publish_confirm, so a
# publish on an established connection stops waiting for a confirm after this long.
# A broker_transport_options "confirm_timeout" is not read by kombu or py-amqp.
PUBLISH_CONFIRM_TIMEOUT_SECONDS = 3.0
_FAILED = "The order was saved but could not be queued. Use retry to dispatch it."
_UNCERTAIN = (
    "The order was saved but queue confirmation was not received. Use retry if it stays pending."
)


def _send(order_id: uuid.UUID, attempt: int) -> None:
    from app.tasks.orders import process_order_task

    process_order_task.apply_async(
        kwargs={"order_id": str(order_id), "dispatch_attempt": attempt},
        queue="orders",
        confirm_timeout=PUBLISH_CONFIRM_TIMEOUT_SECONDS,
        retry=True,
        retry_policy={
            "max_retries": 2,
            "interval_start": 0,
            "interval_step": 0.2,
            "interval_max": 0.5,
        },
    )


def _definite_failure(exc: BaseException) -> bool:
    """Whether the publish never reached a broker connection, so nothing was queued.

    Kombu re-raises socket errors as OperationalError chained from the original, and
    resolvers word a missing host differently: Docker Desktop reports EAI_NONAME for a
    stopped broker container, Docker Engine on Linux reports EAI_AGAIN.
    """
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        if isinstance(current, (ConnectionRefusedError, socket.gaierror)):
            return True
        seen.add(id(current))
        current = current.__cause__
    text = str(exc).lower()
    return (
        "refused" in text or "name or service not known" in text or "nodename nor servname" in text
    )


def publish_order_task(order_id: uuid.UUID, attempt: int) -> DispatchRead:
    started = time.perf_counter()
    pool = ThreadPoolExecutor(max_workers=1)
    future = pool.submit(_send, order_id, attempt)
    try:
        future.result(timeout=PUBLISH_BUDGET_SECONDS)
    except FuturesTimeout:
        logger.warning(
            "publication uncertain",
            extra={"order_id": str(order_id), "attempt": attempt, "dispatch_status": "uncertain"},
        )
        return DispatchRead(status="uncertain", attempt=attempt, detail=_UNCERTAIN)
    except (OperationalError, OSError, TimeoutError) as exc:
        status = "failed" if _definite_failure(exc) else "uncertain"
        logger.warning(
            "publication did not complete",
            extra={
                "order_id": str(order_id),
                "attempt": attempt,
                "dispatch_status": status,
                "error_type": type(exc).__name__,
            },
        )
        detail = _FAILED if status == "failed" else _UNCERTAIN
        return DispatchRead(status=status, attempt=attempt, detail=detail)
    except Exception as exc:
        logger.warning(
            "publication failed",
            extra={
                "order_id": str(order_id),
                "attempt": attempt,
                "dispatch_status": "failed",
                "error_type": type(exc).__name__,
            },
        )
        return DispatchRead(status="failed", attempt=attempt, detail=_FAILED)
    else:
        logger.info(
            "publication confirmed",
            extra={
                "order_id": str(order_id),
                "attempt": attempt,
                "dispatch_status": "confirmed",
                "processing_duration_ms": int((time.perf_counter() - started) * 1000),
            },
        )
        return DispatchRead(status="confirmed", attempt=attempt, detail=None)
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
