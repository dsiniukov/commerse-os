FROM python:3.13.18-slim-bookworm

COPY --from=ghcr.io/astral-sh/uv:0.13.12 /uv /uvx /bin/

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/app/.venv \
    PATH="/app/.venv/bin:$PATH" \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# The application runs from /app/.venv, which uv builds without pip. The base image's
# own pip (and the copies of urllib3, msgpack and setuptools it vendors) is unused, so
# it is removed instead of being scanned and shipped.
RUN python -m pip uninstall --yes --no-cache-dir pip \
    && useradd --create-home --uid 1000 appuser \
    && mkdir /app \
    && chown appuser:appuser /app
WORKDIR /app
USER appuser

COPY --chown=appuser:appuser pyproject.toml uv.lock ./
# The uv cache lives in a BuildKit cache mount, not in an image layer.
RUN --mount=type=cache,target=/home/appuser/.cache/uv,uid=1000,gid=1000 \
    uv sync --locked --no-dev --no-install-project

COPY --chown=appuser:appuser alembic.ini ./
COPY --chown=appuser:appuser alembic ./alembic
COPY --chown=appuser:appuser app ./app

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
