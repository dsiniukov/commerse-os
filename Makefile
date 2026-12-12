# commerse-os developer gates.
#
# The demo is Compose project commerse-os. No target here removes its volumes.
# Tests and clean-start checks run in their own disposable projects, each with its
# own containers, volumes, image tags and (where published) ports:
#
#   commerse-os-test     Pytest: PostgreSQL and Redis only, nothing published
#   commerse-os-cypress  Cypress API and browser tests: ports 3100, 8100, 15673
#   commerse-os-smoke    clean-start check: ports 3200, 8200, 15674
#
# Every target that deletes volumes passes an explicit -p for one of those projects
# and refuses the demo name first.
#
# Host prerequisites: Docker with Compose 2.24.4 or newer for everything; uv 0.13
# for lint-backend; Node 22 with `npm --prefix frontend ci` for the frontend gates
# and Cypress.

COMPOSE ?= docker compose
DEMO_PROJECT := commerse-os

TEST_PROJECT ?= commerse-os-test
E2E_PROJECT ?= $(or $(CYPRESS_PROJECT),commerse-os-cypress)
SMOKE_PROJECT ?= commerse-os-smoke

E2E_WEB_PORT ?= 3100
E2E_API_PORT ?= 8100
E2E_RABBITMQ_PORT ?= 15673
SMOKE_WEB_PORT ?= 3200
SMOKE_API_PORT ?= 8200
SMOKE_RABBITMQ_PORT ?= 15674

TEST_COMPOSE = COMMERSE_IMAGE_PREFIX=$(TEST_PROJECT) $(COMPOSE) -p $(TEST_PROJECT) -f compose.yaml
E2E_COMPOSE = COMMERSE_IMAGE_PREFIX=$(E2E_PROJECT) E2E_WEB_PORT=$(E2E_WEB_PORT) \
	E2E_API_PORT=$(E2E_API_PORT) E2E_RABBITMQ_PORT=$(E2E_RABBITMQ_PORT) \
	$(COMPOSE) -p $(E2E_PROJECT) -f compose.yaml -f compose.cypress.yaml
SMOKE_COMPOSE = COMMERSE_IMAGE_PREFIX=$(SMOKE_PROJECT) SMOKE_WEB_PORT=$(SMOKE_WEB_PORT) \
	SMOKE_API_PORT=$(SMOKE_API_PORT) SMOKE_RABBITMQ_PORT=$(SMOKE_RABBITMQ_PORT) \
	$(COMPOSE) -p $(SMOKE_PROJECT) -f compose.yaml -f compose.smoke.yaml

# $(call require_disposable,<project>): stop unless the name is commerse-os-<purpose>.
define require_disposable
	@case "$(1)" in \
		"$(DEMO_PROJECT)"|"") echo "refusing project '$(1)': that is the demo or empty"; exit 1;; \
		$(DEMO_PROJECT)-*) ;; \
		*) echo "refusing project '$(1)': disposable projects are named $(DEMO_PROJECT)-<purpose>"; exit 1;; \
	esac
endef

.PHONY: help up down logs lint lint-backend lint-frontend typecheck test test-backend \
	test-frontend build compose-config check smoke test-env-up test-env-down \
	e2e-up e2e-down e2e-logs e2e-broker e2e-smoke e2e-api e2e-ui e2e e2e-open \
	clean-start clean-start-down

help:
	@echo "commerse-os"
	@echo "  make up                docker compose up --build (the demo)"
	@echo "  make down              stop the demo; keeps its volumes"
	@echo "  make logs              follow the demo's logs"
	@echo "  make lint              ruff check, ruff format --check, eslint"
	@echo "  make typecheck         frontend tsc --noEmit"
	@echo "  make test              pytest in $(TEST_PROJECT), then vitest"
	@echo "  make build             frontend production build"
	@echo "  make compose-config    validate compose.yaml and both overlays"
	@echo "  make check             lint, typecheck, test, build, compose-config"
	@echo "  make smoke             probe the running demo; starts and deletes nothing"
	@echo "  make test-env-down     delete $(TEST_PROJECT) and its volumes"
	@echo "  make e2e-up            start $(E2E_PROJECT) and wait until it is ready"
	@echo "  make e2e               live broker test, Cypress API and browser tests"
	@echo "  make e2e-down          delete $(E2E_PROJECT) and its volumes"
	@echo "  make e2e-smoke         read-only Cypress smoke against the running demo"
	@echo "  make clean-start       fresh $(SMOKE_PROJECT) from scratch, then wait"
	@echo "  make clean-start-down  delete $(SMOKE_PROJECT) and its volumes"

up:
	$(COMPOSE) up --build

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs -f

lint: lint-backend lint-frontend

lint-backend:
	cd backend && uv run --locked --group dev ruff check .
	cd backend && uv run --locked --group dev ruff format --check .

lint-frontend:
	npm --prefix frontend run lint

typecheck:
	npm --prefix frontend run typecheck

test: test-backend test-frontend

# Pytest owns database behaviour. It runs in the backend image against the test
# project's own PostgreSQL (database commerse_test) and Redis, never the demo's.
test-env-up:
	$(call require_disposable,$(TEST_PROJECT))
	$(TEST_COMPOSE) up -d --wait --wait-timeout 120 postgres redis
	@$(TEST_COMPOSE) exec -T postgres sh -c \
		'psql -U "$$POSTGRES_USER" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '"'"'commerse_test'"'"'" | grep -q 1 \
		|| psql -U "$$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE commerse_test"'

# PYTEST_ARGS is expanded inside a single-quoted shell string, so it must not contain
# single quotes. Use double quotes instead: PYTEST_ARGS='-k "seed or guard"'.
test-backend: test-env-up
	$(TEST_COMPOSE) run --rm --no-deps --build --entrypoint sh \
		-v "$(CURDIR)/backend/app:/app/app" \
		-v "$(CURDIR)/backend/tests:/app/tests" \
		-v "$(CURDIR)/backend/alembic:/app/alembic" \
		-v "$(CURDIR)/backend/pyproject.toml:/app/pyproject.toml:ro" \
		-v "$(CURDIR)/backend/uv.lock:/app/uv.lock:ro" \
		api -c 'export DATABASE_URL="$${DATABASE_URL%/*}/commerse_test" \
			CELERY_BROKER_URL="amqp://guest:guest@127.0.0.1:1//"; \
			exec uv run --locked --group dev pytest $(PYTEST_ARGS)'

test-env-down:
	$(call require_disposable,$(TEST_PROJECT))
	$(TEST_COMPOSE) down -v --remove-orphans

test-frontend:
	npm --prefix frontend test

build:
	npm --prefix frontend run build

compose-config:
	$(COMPOSE) -f compose.yaml config --quiet
	$(COMPOSE) -f compose.yaml -f compose.cypress.yaml config --quiet
	$(COMPOSE) -f compose.yaml -f compose.smoke.yaml config --quiet

check: lint typecheck test build compose-config

smoke:
	curl -fsS --max-time 5 http://127.0.0.1:8000/health/ready
	curl -fsS --max-time 5 -o /dev/null http://127.0.0.1:3000/

# Cypress owns the running browser. API and browser tests change data, so they
# run only against the isolated project. Cypress verifies the project identity
# itself (COMMERSE_E2E_PROJECT) before it stops or starts any container.
e2e-up:
	$(call require_disposable,$(E2E_PROJECT))
	$(E2E_COMPOSE) up --build -d
	./scripts/wait-for-stack.sh $(E2E_PROJECT) http://127.0.0.1:$(E2E_API_PORT) http://127.0.0.1:$(E2E_WEB_PORT)

e2e-broker: e2e-up
	$(E2E_COMPOSE) run --rm --no-deps --entrypoint sh \
		-e BROKER_API_URL=http://api:8000 \
		-v "$(CURDIR)/backend/tests:/app/tests" \
		-v "$(CURDIR)/backend/pyproject.toml:/app/pyproject.toml:ro" \
		-v "$(CURDIR)/backend/uv.lock:/app/uv.lock:ro" \
		api -c 'exec uv run --locked --group dev pytest tests/broker/test_live_path.py'

e2e-api: e2e-up
	COMMERSE_E2E_PROJECT=$(E2E_PROJECT) CYPRESS_BASE_URL=http://127.0.0.1:$(E2E_WEB_PORT) \
		npm --prefix frontend run cy:api

e2e-ui: e2e-up
	COMMERSE_E2E_PROJECT=$(E2E_PROJECT) CYPRESS_BASE_URL=http://127.0.0.1:$(E2E_WEB_PORT) \
		npm --prefix frontend run cy:ui

e2e: e2e-broker e2e-api e2e-ui

e2e-logs:
	$(call require_disposable,$(E2E_PROJECT))
	$(E2E_COMPOSE) logs --no-color

e2e-down:
	$(call require_disposable,$(E2E_PROJECT))
	$(E2E_COMPOSE) down -v --remove-orphans

e2e-open:
	npm --prefix frontend run cy:open

# Read-only: checks the running demo and changes nothing.
e2e-smoke:
	curl -fsS --max-time 5 http://127.0.0.1:8000/health/ready >/dev/null
	curl -fsS --max-time 5 -o /dev/null http://127.0.0.1:3000/
	npm --prefix frontend run cy:smoke

# One-command startup from nothing, without touching the demo.
clean-start:
	$(call require_disposable,$(SMOKE_PROJECT))
	$(SMOKE_COMPOSE) down -v --remove-orphans
	$(SMOKE_COMPOSE) up --build -d
	./scripts/wait-for-stack.sh $(SMOKE_PROJECT) http://127.0.0.1:$(SMOKE_API_PORT) http://127.0.0.1:$(SMOKE_WEB_PORT)

clean-start-down:
	$(call require_disposable,$(SMOKE_PROJECT))
	$(SMOKE_COMPOSE) down -v --remove-orphans
