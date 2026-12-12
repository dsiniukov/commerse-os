# commerse-os

[![CI](https://github.com/dsiniukov/commerse-os/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dsiniukov/commerse-os/actions/workflows/ci.yml?query=branch%3Amain)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A local full-stack order and inventory back office. It keeps stock consistent under concurrent orders, processes each order asynchronously in a separate worker, and stays safe when the same message is delivered more than once.

![Overview dashboard with confirmed value, order counts, and low-stock products](docs/screenshots/01-overview.png)

This repository is an engineering portfolio project. It is a local demonstration with no authentication. Do not expose it to the public internet or to a network you do not control.

## Problem and scope

Wholesale operators need one catalog, one stock figure, and one order outcome. A second click, a retried HTTP request, or a redelivered queue message must not sell the same units twice. Payments, accounts, and multiple tenants are out of scope.

## Features

- Product catalog with search, filters, stock adjustments, archive, and movement history.
- Multi-line orders. The server calculates the total from current catalog prices and stores price snapshots.
- One idempotency key per logical order, including after an ambiguous response.
- PostgreSQL row locks, so an order is confirmed entirely or rejected with stock unchanged.
- RabbitMQ publication after the order commit, reported as `confirmed`, `failed`, or `uncertain` within 8 seconds.
- A separate Celery worker. Duplicate delivery does not deduct stock twice.
- Manual redispatch for a pending or failed order. Confirmed and rejected orders cannot be redispatched.
- A Redis dashboard cache that falls back to PostgreSQL and can be up to 30 seconds stale.
- Cypress tests against the API and the browser, and a Pytest check through a real broker and worker.

## Architecture

The browser talks only to Nginx. Nginx serves the React application and proxies `/api/` and `/health/` to FastAPI. FastAPI commits the order, then publishes the `orders.process_order` task to the durable `orders` queue. The Celery worker consumes that queue and writes the outcome to PostgreSQL. Redis stores one dashboard summary. The diagrams and the remaining failure window are in [docs/architecture.md](docs/architecture.md).

```mermaid
flowchart LR
  browser[Browser] --> nginx[Nginx]
  nginx --> api[FastAPI]
  api --> pg[(PostgreSQL)]
  api --> mq[RabbitMQ]
  mq --> worker[Celery worker]
  worker --> pg
  api --> redis[(Redis)]
  worker --> redis
```

Money is stored in PostgreSQL as `NUMERIC` (prices `NUMERIC(12,2)`, order totals `NUMERIC(14,2)`) and calculated with Python `Decimal`. The API sends prices and totals as decimal strings such as `"1728.00"`, never as floating-point numbers. The browser total is only a preview.

## Stack

Backend: Python 3.13, FastAPI, Pydantic 2, SQLAlchemy 2 with psycopg 3, Alembic, Celery 5.7, PostgreSQL 16, RabbitMQ 4.4, and Redis 7.4.

Frontend: React 19, TypeScript, Vite, React Router, TanStack Query, React Hook Form, Zod, Tailwind CSS, Recharts, and Lucide icons.

Tests: Pytest, Vitest with Testing Library, and Cypress. Versions are pinned in the Dockerfiles, `compose.yaml`, `backend/uv.lock`, and `frontend/package-lock.json`.

## Quick start

To run the demo you need Git and Docker with Docker Compose 2.24.4 or newer (for example, a current Docker Desktop). Node.js, Python, and Make are not needed to run it.

```bash
git clone https://github.com/dsiniukov/commerse-os.git
cd commerse-os
docker compose up --build
```

No `.env` file is required. The images install every application dependency during the build, and the first build takes a few minutes. `make down` (or `docker compose down` without `-v`) stops the demo and keeps its data.

- Application: http://127.0.0.1:3000
- API docs: http://127.0.0.1:8000/docs
- RabbitMQ management: http://127.0.0.1:15672

The RabbitMQ management login is user `commerse`, password `commerse-demo`. These are public demo values from the Compose defaults and `.env.example`. They are not secrets and must not be reused anywhere else.

The seed loads about 55 fictional products and 100 historical orders. SKU `LMP-HARBOR-005` has 5 units, which makes it easy to try a rejected order. The seed runs once per database. Restarting, renaming, editing, or archiving seeded rows does not insert the seed again.

PostgreSQL, Redis, and AMQP are not published to the host. Every published port binds to `127.0.0.1`.

### Upgrading an existing demo volume

A fresh clone with new volumes needs none of this. It applies only if you ran an earlier build of this demo on the same machine.

- The first start adds a `seed_history` table and records that the existing seed is already present. Existing rows, including the timestamps the old seed wrote, are left as they are. Only a new volume gets the current seed.
- RabbitMQ now has a fixed node name (`rabbit@rabbitmq`), so its queue survives a container recreate. The first `docker compose up` after the upgrade recreates the broker under that name, and the new node does not see messages queued under the old generated node name.

Before that first start, while the old stack is still running, check that no order is waiting in the broker:

```bash
docker compose exec rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged
```

Both counts for `orders` should be 0, and the Orders screen filtered by `Pending` should hold no order you care about. If an order is left `PENDING` after the upgrade, use Retry dispatch on its detail page. Nothing in the existing volumes is deleted.

## Developer setup

The gates run on the host and in disposable Compose projects. They need:

- Docker with Compose 2.24.4 or newer
- GNU Make
- uv 0.13 for the backend lint (`make lint-backend`)
- Node.js 22.12 or newer on the 22 line, with npm 10. Run `npm --prefix frontend ci` first. That also downloads the Cypress browser binary.

Pytest runs inside the backend image, so it does not need a local Python.

## Testing

| Check | Command |
| --- | --- |
| Ruff check, Ruff format check, ESLint | `make lint` |
| Frontend type check (`tsc --noEmit`) | `make typecheck` |
| Pytest in project `commerse-os-test`, then Vitest | `make test` |
| Frontend production build | `make build` |
| Validate `compose.yaml` and both overlays | `make compose-config` |
| All of the above | `make check` |
| Live broker test, Cypress API and browser suites, in project `commerse-os-cypress` | `make e2e` |
| Remove the Cypress project and its volumes | `make e2e-down` |
| Read-only checks against the running demo | `make smoke` or `make e2e-smoke` |
| Fresh project `commerse-os-smoke` from nothing | `make clean-start`, then `make clean-start-down` |

The backend has type hints, but no static type checker (such as mypy) is part of the gates.

Each test project has its own containers, volumes, image tags, and ports, so the demo is never touched:

- `commerse-os-test` publishes no ports. Pytest uses its `commerse_test` database and refuses any other database name.
- `commerse-os-cypress` uses ports 3100, 8100, and 15673.
- `commerse-os-smoke` uses ports 3200, 8200, and 15674.

Targets that delete volumes accept only `commerse-os-<purpose>` project names and refuse `commerse-os` itself. Cypress stops and starts RabbitMQ only after it has checked that the browser's base URL is served by that same isolated project.

GitHub Actions workflow: [.github/workflows/ci.yml](.github/workflows/ci.yml). It is continuous integration only and does not deploy or publish anything. The local verification record does not include a hosted run; hosted results are on the repository's Actions page.

## Security model

There is no authentication. These protections exist so that a web page open in the same browser cannot easily drive the API:

- Requests with a Host header other than `localhost`, `127.0.0.1`, or the internal `api` name are refused. This blocks DNS-rebinding pages. Nginx drops unknown hosts without a response.
- A state-changing browser request must be same-origin. The API checks `Sec-Fetch-Site` and `Origin` and returns 403 otherwise.
- Request bodies are limited to 1 MiB. Text fields are trimmed and length-bounded, and control characters are rejected.
- Nginx sends a strict Content Security Policy and hides its version.

These are not access control. Any program running on the same machine can still call the API, and the RabbitMQ management login is a known demo value. Error responses never include stack traces or broker details.

## Engineering decisions

- PostgreSQL is the source of truth. Stock cannot go negative, and an order is all-or-nothing.
- The worker locks the order, reloads that row from the database, then locks products in id order.
- RabbitMQ delivery is at-least-once. Idempotency protects the business effect. There is no exactly-once claim.
- The API commits the order before it publishes. If publication fails, the pending order can be redispatched. There is no outbox.
- The browser reuses one idempotency key until the user confirms they are starting another order.
- Redis is a 30-second cache. A cache miss or a Redis outage reads PostgreSQL. A cache error does not roll back a committed change.
- The API and the worker are separate processes from one codebase.
- AI coding agents wrote and revised the code. Separate review and verification agents, which did not edit the application, checked it. See [docs/case-study.md](docs/case-study.md).

## Limitations

- A crash after the commit and before a confirmed publish can leave a pending order with no message. Recovery is manual redispatch.
- If PostgreSQL is down when a final technical failure is recorded, that `FAILED` status is not written and the order stays `PENDING`.
- Dashboard figures can lag the database by up to 30 seconds.
- There is no authentication, authorization, payments, or multi-tenancy.
- The official base images contain operating-system packages with published vulnerabilities. They are pinned to the newest patch tags available on 4 Dec 2026.
- Confirmed order value is not collected revenue.
- A request body with a bare `NaN` or `Infinity` literal (not valid JSON, but accepted by Python's parser) gets the generic 500 error envelope instead of a 422. Nothing is stored and no stack trace is returned.
- If you leave the new-order page while its request is still in flight and come back, a retry of that order is ignored until the first request settles. The same idempotency key is kept, so the order is still created at most once.

## Repository

- `backend/` FastAPI, Celery, Alembic, and Pytest
- `frontend/` React back office, Vitest, and Cypress
- `docs/` architecture, decisions, the implementation plan, the case study, and screenshots
- `scripts/` the bounded readiness check used by the Makefile and CI
- `.github/workflows/ci.yml` quality and integration checks

Screenshots of the running application are in [docs/screenshots](docs/screenshots/README.md).

## Later

Authentication and a transactional outbox are the next decisions. They are not part of v0.1.0.

## License

commerse-os is released under the [MIT License](LICENSE). Copyright (c) 2026 Dmytro Siniukov. Third-party dependencies keep their own licenses; they are installed from npm, PyPI, and the official container images and are not vendored in this repository.
