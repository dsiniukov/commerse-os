from fastapi import FastAPI

from app.api.errors import register_exception_handlers
from app.api.guard import RequestGuardMiddleware
from app.api.health import router as health_router
from app.core.config import get_settings
from app.core.logging import configure_logging
from app.modules.activity.router import router as activity_router
from app.modules.dashboard.router import router as dashboard_router
from app.modules.orders.router import router as orders_router
from app.modules.products.router import router as products_router

configure_logging()
settings = get_settings()

app = FastAPI(title="commerse-os", version="0.1.0")
app.add_middleware(
    RequestGuardMiddleware,
    allowed_hosts=settings.allowed_host_set(),
    max_body_bytes=settings.max_request_body_bytes,
)
register_exception_handlers(app)
app.include_router(health_router)
app.include_router(products_router)
app.include_router(orders_router)
app.include_router(dashboard_router)
app.include_router(activity_router)
