from celery import Celery
from celery.signals import worker_process_init
from kombu import Queue

from app.core.config import get_settings
from app.core.logging import configure_logging

configure_logging()
settings = get_settings()

celery_app = Celery(
    "commerse-os",
    broker=settings.celery_broker_url,
)
celery_app.conf.update(
    task_ignore_result=True,
    result_backend=None,
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    task_default_delivery_mode=2,
    task_default_queue="orders",
    broker_connection_retry_on_startup=True,
    broker_connection_timeout=2,
    worker_prefetch_multiplier=1,
    # Keep the root handler from configure_logging(), so worker logs carry the same
    # key=value fields (order_id, attempt) as the API. Celery would otherwise replace it.
    worker_hijack_root_logger=False,
    task_queues=(Queue("orders", durable=True),),
    broker_transport_options={
        "confirm_publish": True,
        "max_retries": 2,
        "interval_start": 0,
        "interval_step": 0.2,
        "interval_max": 0.5,
    },
    task_publish_retry_policy={
        "max_retries": 2,
        "interval_start": 0,
        "interval_step": 0.2,
        "interval_max": 0.5,
    },
)


@worker_process_init.connect
def dispose_inherited_pool(**_kwargs: object) -> None:
    """Drop pool state inherited across Celery's prefork without closing the parent sockets."""
    from app.core.database import engine

    engine.dispose(close=False)


# Import after the app exists so the task module can register without a cycle.
from app.tasks import orders as _order_tasks  # noqa: E402, F401
