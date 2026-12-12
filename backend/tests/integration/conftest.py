import os
from collections.abc import Iterator

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.engine import make_url

from app.core.database import SessionLocal
from app.main import app


def _require_test_database() -> str:
    url = os.environ.get("DATABASE_URL", "")
    if not url or make_url(url).database != "commerse_test":
        pytest.fail(
            "Integration tests refuse to run unless DATABASE_URL points at the "
            "commerse_test database. The demo database must not be truncated."
        )
    return url


@pytest.fixture(scope="session", autouse=True)
def migrated_test_database() -> None:
    url = _require_test_database()
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", url)
    command.upgrade(config, "head")


@pytest.fixture(autouse=True)
def clean_tables() -> Iterator[None]:
    yield
    session = SessionLocal()
    try:
        session.execute(
            text(
                "TRUNCATE TABLE order_events, inventory_movements, order_items, "
                "orders, products, seed_history RESTART IDENTITY CASCADE"
            )
        )
        session.execute(text("ALTER SEQUENCE order_number_seq RESTART WITH 1"))
        session.commit()
    finally:
        session.close()


# The API only answers to allowed Host names; TestClient's default is "testserver".
BASE_URL = "http://localhost"


@pytest.fixture
def client() -> Iterator[TestClient]:
    with TestClient(app, base_url=BASE_URL) as test_client:
        yield test_client


@pytest.fixture
def raw_client() -> Iterator[TestClient]:
    """A client that returns 500 responses instead of re-raising server exceptions."""
    with TestClient(app, base_url=BASE_URL, raise_server_exceptions=False) as test_client:
        yield test_client
