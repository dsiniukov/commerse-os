import logging

from redis import Redis

from app.core.config import get_settings

logger = logging.getLogger(__name__)

DASHBOARD_SUMMARY_KEY = "dashboard:summary:v1"


def _client() -> Redis:
    settings = get_settings()
    return Redis.from_url(
        settings.redis_url,
        socket_connect_timeout=1,
        socket_timeout=1,
    )


def redis_available() -> bool:
    client = _client()
    try:
        return bool(client.ping())
    except Exception:
        logger.warning("redis is unavailable", exc_info=True)
        return False
    finally:
        client.close()


def cache_get(key: str) -> str | None:
    client = _client()
    try:
        value = client.get(key)
    except Exception:
        logger.warning("redis read failed", exc_info=True)
        return None
    finally:
        client.close()
    if value is None:
        return None
    if isinstance(value, bytes):
        return value.decode()
    return str(value)


def cache_set(key: str, value: str, ttl_seconds: int) -> None:
    client = _client()
    try:
        client.set(key, value, ex=ttl_seconds)
    except Exception:
        logger.warning("redis write failed", exc_info=True)
    finally:
        client.close()


def cache_delete(key: str) -> None:
    client = _client()
    try:
        client.delete(key)
    except Exception:
        logger.warning("redis delete failed", exc_info=True)
    finally:
        client.close()
