from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+psycopg://commerse:commerse-demo@localhost:5432/commerse"
    redis_url: str = "redis://localhost:6379/0"
    celery_broker_url: str = "amqp://commerse:commerse-demo@localhost:5672//"
    low_stock_threshold: int = 5
    dashboard_cache_ttl_seconds: int = 30
    # Host names the API answers to. The demo binds published ports to 127.0.0.1,
    # and containers reach the API as "api".
    allowed_hosts: str = "localhost,127.0.0.1,api"
    max_request_body_bytes: int = 1_048_576

    def allowed_host_set(self) -> frozenset[str]:
        return frozenset(
            host.strip().lower() for host in self.allowed_hosts.split(",") if host.strip()
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()
