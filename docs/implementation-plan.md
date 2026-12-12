# commerse-os implementation plan

This is the living copy of the approved plan. Checklist items are marked only after the corresponding check has been run.


## Current state

Milestones 1 through 5 are complete, followed by a pre-release remediation pass (see [Pre-release remediation](#pre-release-remediation)). As of the verification record (4 Dec 2026), hosted GitHub Actions had not run. The repository is released under the MIT License ([LICENSE](../LICENSE)). Orders commit as `PENDING`, then the API publishes the `orders.process_order` task to the durable `orders` queue. The separate worker confirms or rejects the order. `POST /api/v1/orders/{id}/retry` republishes a pending or failed order. The dashboard summary is cached in Redis for 30 seconds. The back office reads those APIs at `/`, `/products`, `/orders`, `/orders/new`, `/orders/:id`, and `/activity`. `GET /api/v1/activity` was added for the activity screen; the approved plan already specified it. The name stays exactly `commerse-os`.

The release-candidate verification recorded here earlier (revision `ac561ee`, `24aa900` before the author-email rewrite described there) is superseded by the [Verification record](#verification-record) at the end of this file.

Two image/install adjustments were required for the build to succeed:

- The frontend build stage uses `node:22.23.5-bookworm` instead of `node:22.23.5-alpine`. Same Node patch. Alpine's musl image did not install Vite 8's Rolldown native binding through npm.
- The frontend image runs `npm ci`. A direct `ajv` 8 devDependency satisfies the optional peer that conflicted with ESLint's nested `ajv` 6.

The architecture, stack, functional scope, and remaining milestones are unchanged. Do not push unless asked.

## Locked decisions

These defaults keep the POC inside the spec. They are not extra product scope.

- Modular monolith. One backend image runs the API and the Celery worker. No microservices, transactional outbox, WebSockets, auth, payments, Kafka, or Kubernetes.
- Sync FastAPI route handlers and one SQLAlchemy 2.x engine shared by API and worker code. PostgreSQL isolation stays `READ COMMITTED`. Correctness comes from row locks, constraints, and short transactions.
- Idempotency key is a UUID in the create-order JSON body. The browser keeps one key for one logical order. Identical replay returns the existing order with HTTP 200. A different payload for the same key returns HTTP 409. Duplicate product IDs in one order return HTTP 422.
- The order transaction commits before publication. There is no outbox. First create returns HTTP 202 with `dispatch.status` of `confirmed`, `failed`, or `uncertain`. The order stays `PENDING` unless the worker later finishes it.
- Worker treats only `PENDING` for the current `dispatch_attempt` as processable. `CONFIRMED` and `REJECTED` are inventory no-ops. `FAILED` is not auto-processed. `POST /orders/{id}/retry` resets `FAILED` to `PENDING` under a row lock, or republishes a `PENDING` order, then publishes a new attempt. `CONFIRMED` and `REJECTED` return HTTP 409.
- No Celery result backend. Order status lives in PostgreSQL. Redis is cache-aside only.
- Redis caches one dashboard summary key for 30 seconds. Cache errors are logged and ignored. Product and order routes do not read Redis. Readiness depends on PostgreSQL only. Redis and RabbitMQ appear as dependency details and do not by themselves fail `/health/ready`.
- Low stock means `1..5` units. Out of stock means `0`. The API returns `stock_status`. Seeded SKU `LMP-HARBOR-005` ("Harbor Signal Lamp") has exactly 5 units.
- Money is `NUMERIC` in PostgreSQL and `Decimal` in Python, quantized to `0.01` with `ROUND_HALF_UP`. JSON exposes decimal strings. SKUs are trimmed and stored uppercase.
- Dashboard "confirmed order value" is labeled as confirmed order value, never as collected revenue.
- Compose defaults live in [compose.yaml](../compose.yaml), so `docker compose up --build` needs no `.env`. [.env.example](../.env.example) documents the same demo-only values. Published ports bind to `127.0.0.1`.
- Dependency locks: `uv.lock` for Python and `package-lock.json` for npm. Image tags are the patch pins below, never `latest`, a floating major, a release candidate, or an experimental build.
- Local worker concurrency is 2. Prefetch is 1. Pool is prefork.
- Theme switching, extra charts, rich activity filters, URL-synced filters, and motion are optional and are dropped in that order if time runs out. Correctness, the broker path, and one-command startup are not dropped. Cypress replaces Playwright for browser and API-level end-to-end checks.

## Architecture

```mermaid
flowchart TD
  browser[Browser_3000]
  nginx[Nginx_React]
  api[FastAPI]
  mq[RabbitMQ]
  worker[CeleryWorker]
  init[Alembic_and_seed]
  pg[PostgreSQL]
  redis[Redis]

  browser --> nginx
  nginx -->|"/api and /health"| api
  api -->|SQLAlchemy| pg
  init -->|migrate_and_seed| pg
  api -->|publish_after_commit| mq
  mq -->|consume| worker
  worker -->|atomic_transaction| pg
  api -->|cache_aside| redis
  worker -->|best_effort_invalidate| redis
```

Nginx serves the SPA and proxies `/api/` and `/health/` to the API on the same origin. Swagger stays on the API port. The init container runs once, then API and worker start.

## Repository layout

Match the requested monorepo. Domain modules own models, Pydantic schemas, service functions, and thin routers:

- [backend/app/core](../backend/app/core): settings, engine/session, logging, Redis helper, Celery app
- [backend/app/modules/products](../backend/app/modules/products), [orders](../backend/app/modules/orders), [inventory](../backend/app/modules/inventory), [dashboard](../backend/app/modules/dashboard), [activity](../backend/app/modules/activity)
- [backend/app/tasks/orders.py](../backend/app/tasks/orders.py): Celery entrypoint that opens a session and calls the order service
- [backend/app/scripts/seed.py](../backend/app/scripts/seed.py)
- [frontend/src/features](../frontend/src/features): dashboard, products, orders, activity
- [docs/architecture.md](architecture.md) and [docs/implementation-plan.md](implementation-plan.md)

Business rules and transaction boundaries stay in service functions. Routers parse input, call services, and map errors.

## Database

One Alembic migration creates the five tables, constraints, and indexes. UUID primary keys use `gen_random_uuid()`. Timestamps are `timestamptz` in UTC.

- `products`: `sku` unique, `price NUMERIC(12,2) >= 0`, `stock_quantity >= 0`, `is_active`, timestamps. Indexes on `sku`, `category`, `is_active`, `stock_quantity`.
- `orders`: unique `order_number` from sequence `order_number_seq` formatted `ORD-000001`, unique `idempotency_key`, `request_fingerprint`, `customer_name`, status check (`PENDING`, `CONFIRMED`, `REJECTED`, `FAILED`), `total_amount NUMERIC(14,2) >= 0`, nullable `failure_reason`, timestamps. Two lightweight attempt columns, not a separate table: `dispatch_attempt INTEGER NOT NULL DEFAULT 0` and `processing_attempts INTEGER NOT NULL DEFAULT 0`. Indexes on `status`, `created_at`, `customer_name`.
- `order_items`: FKs to orders and products, `quantity > 0`, `unit_price NUMERIC(12,2) >= 0`, unique `(order_id, product_id)`.
- `inventory_movements`: FK to product, nullable FK to order, signed `quantity_delta`, `reason`, `created_at`. Indexes on `product_id`, `order_id`, `created_at`.
- `order_events`: FK to order, `event_type`, `details JSONB`, `created_at`. Indexes on `order_id`, `event_type`, `created_at`.

Product and order FKs are `ON DELETE RESTRICT`. Archiving sets `is_active = false`. Referenced products are never hard-deleted.

Event types: `order_created`, `dispatch_confirmed`, `dispatch_failed`, `dispatch_uncertain`, `order_confirmed`, `order_rejected`, `order_failed`, `order_redispatched`.

Dispatch event details include `attempt`, a safe `detail`, and a timestamp. Those rows are what the UI reads after a reload. The order payload also includes a `dispatch` projection derived from the latest dispatch event. PostgreSQL remains the source of truth; the projection is not a second store.

`dispatch_attempt` increments in the locked retry/redispatch transaction and is sent in the task message. `processing_attempts` counts worker executions of the current attempt and resets to 0 when the attempt increments. Together they stop a stale failure from overwriting a newer attempt and stop worker-loss redelivery from looping without a bound.

## Order processing

```mermaid
sequenceDiagram
  participant UI as ReactUI
  participant API as FastAPI
  participant DB as PostgreSQL
  participant MQ as RabbitMQ
  participant Worker as CeleryWorker
  participant Cache as Redis

  UI->>API: POST /orders with the same logical idempotency_key
  API->>DB: Insert PENDING order, items, order_created
  API->>DB: Commit
  API->>MQ: Publish process_order with confirm
  alt Confirm received
    API->>DB: Record dispatch_confirmed
    API-->>UI: 202 dispatch confirmed
  else Definite publish failure
    API->>DB: Record dispatch_failed
    API-->>UI: 202 dispatch failed
  else Confirm times out or outcome is ambiguous
    API->>DB: Record dispatch_uncertain
    API-->>UI: 202 dispatch uncertain
  end
  MQ->>Worker: Deliver task, possibly more than once
  Worker->>DB: Fresh session, lock order, lock products by id
  alt Not PENDING or attempt is stale
    Worker->>DB: Commit with no stock change
  else Stock and active checks pass
    Worker->>DB: Deduct stock, movements, CONFIRMED
  else Any item unavailable
    Worker->>DB: REJECTED, preserve stock
  end
  Worker->>Cache: Best-effort invalidation
  Worker->>MQ: Ack
  loop Bounded poll while PENDING
    UI->>API: GET /orders/id
    API->>DB: Read status and dispatch events
    API-->>UI: Current order
  end
```

Publication stays commit-then-publish. The publisher uses Celery/Kombu publisher confirms, not an outbox.

Publisher settings on the API send path:

- `broker_transport_options.confirm_publish = True`
- `confirm_timeout = 3` seconds, passed on each `apply_async` call. Kombu ignores it as a transport option (see [Pre-release remediation](#pre-release-remediation)).
- producer `max_retries = 2`, with `interval_start = 0`, `interval_step = 0.2`, `interval_max = 0.5`
- connection timeout 2 seconds
- an 8-second wall-clock budget around the publish call so a dead broker cannot hold the HTTP request

Classification:

- `confirmed`: the broker acknowledgement returned before the budget expired.
- `failed`: the connection was refused or the broker nacked before delivery could be assumed.
- `uncertain`: the confirm timed out, the socket dropped after the publish was attempted, or the 8-second budget expired. A message might already be in the queue. Duplicate delivery stays safe.

The worker consumer is separate from this budget. `broker_connection_max_retries` stays at Celery's default of 100 for the worker so the consumer can reconnect. The API does not inherit an infinite producer retry. `broker_connection_retry_on_startup = True` for the worker.

Each publish and each redispatch writes one dispatch event after the order commit, in its own short transaction. If that event write fails, the response still returns the order id and the classification already known to the API.

Worker transaction, in order:

1. Open a new session. Never reuse a session, connection, or transaction from another task or process.
2. `SELECT orders FOR UPDATE`.
3. If status is not `PENDING`, or `dispatch_attempt` does not match the message, commit and return without touching stock.
4. Increment `processing_attempts`. If it is already above 4 for this attempt, mark `FAILED` in this same transaction, insert `order_failed`, commit, and ack. Do not call `self.retry`.
5. `SELECT products FOR UPDATE` for every item product, ordered by `id`.
6. If any product is inactive or `stock_quantity < quantity`, set `REJECTED`, store a safe `failure_reason`, insert `order_rejected`, and do not insert movements.
7. Otherwise subtract stock, insert negative movements with reason `order_confirmed`, set `CONFIRMED`, insert `order_confirmed`.
8. Commit, then delete the dashboard cache key. A cache failure is logged only.
9. Set a local `lock_timeout` of 5 seconds.

Retry policy:

- Do not use `autoretry_for`.
- `acks_late = True` and `task_reject_on_worker_lost = True`, so a dead worker returns the message to the durable queue.
- Explicit `self.retry` only for transient database and lock errors, `max_retries = 3`, exponential backoff with jitter, maximum delay 30 seconds.
- Insufficient stock is a committed business result, not a retry.
- Worker-loss redelivery resets Celery's `request.retries`. The `processing_attempts` cap of 4 per `dispatch_attempt` is the backstop that acks and stops the loop once PostgreSQL is reachable.
- Prefetch is 1. Compose runs `--pool=prefork --concurrency=2`.

Exhausted technical failure:

1. Roll back the failed processing transaction and close that session.
2. Open a fresh session.
3. Lock the order row and reload status and `dispatch_attempt`.
4. Mark `FAILED` and insert `order_failed` in that same transaction only when status is still `PENDING` and `dispatch_attempt` still equals the message attempt.
5. Do not overwrite `CONFIRMED` or `REJECTED`. Do not overwrite a newer attempt that is still `PENDING`.
6. If this recording transaction cannot reach PostgreSQL, log it and leave the order unchanged. Manual redispatch remains available. A later redelivery can try again until the attempt cap is persisted.

Remaining limitation, to document in the README: until that failure row can be written, a crash loop can redeliver. After the database accepts the cap or the `FAILED` update, redelivery stops. This POC does not claim exactly-once delivery, and it does not add an outbox.

Fingerprint is SHA-256 of normalized customer name plus sorted `product_id:quantity` pairs. Concurrent creates race on the unique idempotency key; the loser reloads the winner and returns 200 or 409. One order row exists.

Authoritative totals are `sum(quantity * current unit price)` at create time. Those unit prices are stored on `order_items`. Later catalog edits do not rewrite snapshots. The worker does not reprice.

## SQLAlchemy process safety

Create the engine once with `pool_pre_ping=True`, `pool_size=5`, and `max_overflow=5`. Do not open connections at import time.

The Celery worker uses the prefork pool. On `worker_process_init`, call `engine.dispose(close=False)` so each child drops inherited pool state without closing sockets still owned by the parent. Each child then opens its own connections. This is the SQLAlchemy 2.x fork guidance.

Every task execution creates a new `Session`, commits only on success, rolls back on exception, and closes the session in `finally`. The failure-recording path uses another new session with the same cleanup. No session is stored on the task instance or shared across forked processes.

## API

Prefix `/api/v1`. A request guard runs before routing: an unknown Host header returns 400, a cross-site state-changing browser request returns 403, a body over 1 MiB returns 413, and a NUL character in a query parameter returns 422, all in the error envelope. Consistent list shape: `items`, `page`, `page_size`, `total`. Default page size 20, maximum 100. Sort fields are whitelisted. Errors use `{ "code", "message", "details" }`.

- Products: list, create, get, patch, archive, inventory adjustment, movement list. Extra read `GET /products/categories` supplies the filter dropdown for paginated data. List filters: search on name or SKU, category, stock status, sort by name, price, stock quantity, created date. Archived products are hidden unless `include_archived=true`. Adjustment takes a non-zero signed delta and a reason, locks the product, rejects a negative result, and writes one movement. Reason for manual changes is `manual_adjustment`. These routes do not require Redis.
- Orders: list, create, get, retry, events. List filters: search on order number or customer name, status, sort by created date, total, status, order number, customer name. Create body: `idempotency_key`, `customer_name`, `items[{product_id, quantity}]`. Response includes the persisted order and `dispatch.status` of `confirmed`, `failed`, or `uncertain`, plus `attempt` and a safe `detail`. Get includes items, current product SKU/name, events, and the derived dispatch projection. These routes do not require Redis.
- `GET /dashboard/summary`: confirmed value and order count for 30 days, active products, low-stock count, daily confirmed value and count, 30-day status counts, recent orders, low-stock products. Cache key `dashboard:summary:v1`. Redis errors fall back to PostgreSQL.
- `GET /activity`: order events joined to order number, filter by `order_id` and `event_type`.
- `GET /health/live` returns process liveness. `GET /health/ready` returns 200 when PostgreSQL answers and includes Redis and RabbitMQ status without failing the check on Redis.

Mutations that change products, stock, or orders delete the dashboard key after commit. A failed delete does not fail the mutation.

OpenAPI and Swagger are served at `/docs` on port 8000.

## Frontend

Vite, React, TypeScript strict, React Router, TanStack Query, Tailwind CSS, Lucide, React Hook Form, Zod, Recharts, Vitest, and Testing Library. Tables and dialogs are small local components on native `<table>` and `<dialog>`. TanStack Table and shadcn/ui from the approved plan were not used. Inter is bundled with `@fontsource/inter` so the demo does not call a font CDN. No Redux and no global store.

Visual system: charcoal sidebar (`slate-950`), slate canvas, white cards, blue-600 primary, green confirmed, amber pending, red rejected or failed. Desktop-first, usable down to a narrow laptop width. English copy. Sidebar entries: Overview, Products, Orders, Activity. Top bar: breadcrumbs and a "Local demo" indicator. Theme switching is optional.

Routes, lazy-loaded: `/`, `/products`, `/orders`, `/orders/new`, `/orders/:id`, `/activity`.

- Dashboard: heading, Create Order, four KPI cards, daily confirmed-value chart, status distribution, recent orders, low-stock list.
- Products: debounced search, category and stock filters, sortable paginated table, create/edit dialog, adjustment dialog, archive confirmation, stock badges.
- Orders: search, status filter, table, details with items and timeline, Retry or Redispatch when the status allows it.
- Create order: customer name, searchable selector of active products, dynamic lines, live preview from displayed prices. Preview copy states the server total is authoritative. Do not change stock or show a terminal status before the API and worker say so.
- Activity: timestamp, order number, event type, outcome, details. Basic event-type and order filters are in the mandatory slice. Richer filter UX is optional.

Logical idempotency key:

- Generate one UUID when the user starts a logical order, and keep it in component state and `sessionStorage`.
- Network errors, timeouts, and ambiguous responses retry the same key and the same normalized payload. A second click of Submit does not mint a new key.
- Generate a new key only after the user confirms that the unresolved order is abandoned and starts another. After an ambiguous failure the form is locked to the submitted payload, so a retry cannot change the fingerprint. The server returns 409 for the same key with a different fingerprint. (Deviation: the approved plan also minted a new key when the payload was edited after a failure. Locking the form is stricter.)
- An ambiguous failure therefore cannot create a second order. The retry either creates the original order or receives the one the first request already stored.

Bounded polling on the order detail screen, and on the post-submit status panel:

- Every 1 second for the first 15 seconds.
- Every 3 seconds after that.
- Stop automatic polling at about 60 seconds if the order is still `PENDING`.
- Show a clear delayed-processing message, with manual Refresh and Redispatch.
- Stop immediately when the status is `CONFIRMED`, `REJECTED`, or `FAILED`, and never poll an order whose query is in an error state (for example an unknown id).
- Dispatch `failed` and `uncertain` stay visible after reload because they come from the order events, not from the create-response toast.
- When polling observes a terminal status, invalidate orders, that order, products, dashboard, and activity.

Skeletons, empty states, error states with retry, and toasts are required. A Vite dev proxy to the API is a local convenience only. The demo path is Nginx. No WebSockets.

## Compose, images, and seed

Pins verified against official Docker library tags on 4 Dec 2026. All listed images publish `linux/amd64` and `linux/arm64`. No `platform: linux/amd64` override, so Docker Desktop on Apple Silicon does not force emulation.

- API and worker base: `python:3.13.18-slim-bookworm`
- Frontend build: `node:22.23.5-bookworm` (Node 22 Jod). Alpine was replaced after Rolldown's musl binding failed to install. See Current state.
- Frontend runtime: `nginx:1.30.8-alpine` (stable line, not mainline 1.31)
- `postgres:16.16-alpine`
- `redis:7.4.12-alpine`
- `rabbitmq:4.4.1-management-alpine` with a dedicated `commerse` user

Compatibility chosen for this set:

- Celery 5.7.0, the current stable release, supports CPython 3.13 and requires Kombu 5.7.x. Kombu 5.7's pyamqp transport supports `confirm_publish` and RabbitMQ 4.x.
- RabbitMQ 4.4.1 is the current supported 4.x release. The POC uses a durable classic queue and persistent messages.
- SQLAlchemy 2.x and psycopg 3 support PostgreSQL 16 and Python 3.13.
- Redis is not a Celery broker or result backend. redis-py only uses Redis 7.4 as the dashboard cache.
- Nginx only serves the built SPA and proxies `/api/` and `/health/`.

At scaffold time, lock Celery 5.7.0, Kombu 5.7.x, and the other Python and npm packages to current stable releases compatible with these pins. If a patch tag has been rebuilt when implementation starts, stay on the newest patch of the same minor version and record the substitution in the implementation plan. Do not jump majors and do not use a release candidate.

Named volumes for Postgres and RabbitMQ. RabbitMQ has a fixed `hostname: rabbitmq`, so its node name, and with it the durable queue stored on the volume, survives a container recreate. Image tags are `${COMMERSE_IMAGE_PREFIX:-commerse-os}-backend:0.1.0` and `-frontend:0.1.0`, so a disposable project builds its own tags. The overlays use `!override`, which needs Docker Compose 2.24.4 or newer. No host ports for Postgres, Redis, or AMQP. The demo Compose file does not bind-mount source into the containers, which avoids Docker Desktop file-sharing failures. Healthchecks use a `start_period` long enough for RabbitMQ (about 40 seconds) and Postgres (about 10 seconds). API and worker `depends_on` the healthy dependencies and `init` with `service_completed_successfully`. Worker `stop_grace_period` is 30 seconds so an in-flight task can ack. Restart policy is `unless-stopped` for long-running services and `no` for `init`.

`init` waits for a healthy database, runs `alembic upgrade head` and `python -m app.scripts.seed`, then exits. Worker command: `celery -A app.core.celery_app:celery_app worker --loglevel=info --pool=prefork --concurrency=2 --prefetch-multiplier=1`. Frontend proxies to `http://api:8000` and uses `try_files` for client routes.

Local URLs:

- App: `http://localhost:3000`
- Swagger: `http://localhost:8000/docs`
- RabbitMQ management: `http://localhost:15672`

Seed is deterministic (`random.Random(42)` and UUID v5 natural keys) and runs once per database. Migration `0002_seed_history` adds a `seed_history` table. The seed takes a PostgreSQL advisory lock and records `demo_dataset_v1` in the same transaction as its rows. A database seeded before the marker existed is recognised by the fixed UUID v5 id of the Harbor Signal Lamp and only receives the marker. A non-empty database with neither is left alone. Renaming, editing, or archiving seeded rows does not trigger a reseed. It inserts final stock, not a second deduction pass: about 55 fictional wholesale products, at least five low or zero stock, about 100 orders across the previous 30 days, items, movements for confirmed historical orders, and matching events. Historical rows are inserted already `CONFIRMED` or `REJECTED`. Every historical timestamp falls before the current day.

Demo credentials are local and documented as unsafe on a public network. README states that authentication is intentionally absent.

## Tests and CI

Backend pytest against real PostgreSQL. Concurrency tests use separate sessions or connections, not SQLite.

Existing checks:

- Product create, duplicate SKU, validation, adjustment that would go negative, adjustment success and movement row.
- Order create, server-side total, duplicate line rejection, idempotent replay, fingerprint conflict.
- Worker success, insufficient stock with unchanged quantities, multi-item all-or-nothing, second delivery does not deduct again.
- Two concurrent orders against `stock_quantity = 5` that cannot both succeed. Final stock is non-negative and matches the single winner.
- Dashboard cache hit and invalidation after a mutation, plus a forced Redis failure that still returns database data for the dashboard.

Additional acceptance checks:

- Two concurrent HTTP creates with the same idempotency key and payload insert one order.
- A frontend test rejects the first submit with a network error and submits again. Both requests carry the same idempotency key and normalized payload. A new key is sent only after the user confirms abandoning the first order.
- After an order is `CONFIRMED`, the failure recorder for the old `dispatch_attempt` leaves it `CONFIRMED` and does not add a conflicting failure event.
- A concurrent inventory adjustment and order processing against the same product cannot leave negative stock. The check constraint and the row locks both hold.
- With Redis unreachable, product create, inventory adjustment, and order create still succeed.
- Publication to an unreachable broker returns within the 8-second budget, leaves a `PENDING` order, and records `dispatch_failed` or `dispatch_uncertain`.
- After the real broker is available, redispatch of that original order is consumed by a separate Celery worker and reaches a terminal status. This test uses RabbitMQ and a worker process, not eager mode.

CI in [.github/workflows/ci.yml](../.github/workflows/ci.yml) has three jobs on `ubuntu-24.04` with actions pinned to commit SHAs. The backend job installs the locked uv environment, runs Ruff check and format, and runs pytest against PostgreSQL and Redis service containers with a closed AMQP port. The frontend job runs `npm ci` without the Cypress binary, ESLint, tsc, Vitest, and the Vite build. The integration job validates the Compose files, starts the isolated `commerse-os-cypress` stack, waits for the API, frontend, and worker with a time limit, runs the live broker test and the Cypress smoke, API, and browser suites, uploads logs on failure, and always removes that project. No deploy pipeline.

Frontend also keeps the production build, Zod form tests, and an order status rendering test.

Manual smoke, required before calling the release done: clean `docker compose up --build`, check seed and dashboard, adjust stock, place a multi-item order, watch `PENDING` become terminal, confirm stock and metrics, reject an order for `LMP-HARBOR-005` without partial deduction, restart and confirm no duplicate seed. Browser verification uses the running app. Screenshots in [docs/screenshots](screenshots) are captured only after that smoke test. Cypress is the browser and same-origin API runner. `make e2e-smoke` reads the demo. `make test` runs pytest in project `commerse-os-test`. `make e2e-api` and `make e2e-ui` use project `commerse-os-cypress`. None of them deletes demo volumes.

## Milestones and exit checks

Work in this order. Each milestone is verified before the next one starts. If time runs short, simplify optional UI before cutting a correctness or startup requirement.

1. Foundation. Pinned Compose stack, health endpoints, fork-safe engine, migration including attempt columns, and idempotent seed. Exit when `docker compose up --build` serves `/health/ready` and seeded products are readable.
2. Core backend plus the Cypress foundation. Product catalog, inventory adjustments, order create/list/get, validation, pagination, and idempotency, including the concurrent same-key HTTP test. Cypress is installed with a read-only demo smoke test and API tests that run on an isolated Compose project. Exit when those API tests pass on PostgreSQL and the Cypress commands that exist have been run. Publication stays `not_dispatched` until milestone 3.
3. Background processing and API-level integration. Publisher confirms and the bounded publish budget, prefork worker at concurrency 2, transactional stock processing, attempt-scoped failure handling, redispatch, dashboard cache, and Redis-down fallback. Cover the live RabbitMQ, Celery, PostgreSQL, and Redis behavior with integration tests. Exit when a separate worker confirms or rejects an order and the stale-failure and negative-stock races pass.
4. Frontend and browser journeys. Shell and all six routes on live API data, one key per logical order, bounded polling, reload-safe dispatch errors, and the visual system above. Cypress covers the critical user journeys that the UI actually implements.
5. Quality and release. Cypress regression suite, GitHub Actions, responsive pass, Compose smoke test, and [docs/architecture.md](architecture.md). Exit when the definition of done is checked against observed behavior. Anything not verified stays listed as unverified.

Revised checklist:

- [x] Compose starts from a clean tree with pinned images, migrates, and seeds without a hand-written `.env`
- [x] Products and inventory adjustments persist, and stock cannot go negative
- [x] One logical order uses one idempotency key across browser retries
- [x] Concurrent identical creates insert one order
- [x] Commit-then-publish returns `confirmed`, `failed`, or `uncertain` within 8 seconds
- [x] A separate concurrency-2 worker processes the task exactly once for stock
- [x] A stale technical failure cannot overwrite `CONFIRMED` or `REJECTED`
- [x] Redis loss does not block catalog or order operations
- [x] Redispatch after the broker is back processes the original pending order
- [x] The UI polls on the 1s / 3s / 60s schedule and still shows dispatch errors after reload
- [x] Critical tests, the production frontend build, and the README match what was actually run

Local commits, one per completed milestone, happen only as implementation proceeds. No force-push and no remote push.

## Pre-release remediation

An independent audit of revision `ac561ee` found defects that the existing checks did not catch. This pass fixed them without changing the architecture. Recorded deviations from the approved plan:

- Seed: a `seed_history` marker table (migration `0002_seed_history`) replaces the natural-key skip. The old skip looked up `LMP-HARBOR-005`, so renaming that product made the next `init` fail on a duplicate primary key and the API never started.
- Publisher: `confirm_timeout` is passed on each `apply_async` call. As a broker transport option it was ignored. The 8-second budget is unchanged.
- Create and redispatch return the outcome of the publish attempt they made. If the dispatch event cannot be written afterward (for example, lock contention with a worker), the response keeps the known outcome and says it was not recorded. If the attempt cannot be advanced, nothing is published and the response is `not_dispatched`. A later read of an order whose current attempt has no recorded result reports `uncertain`, because each attempt is committed before it is published. Advancing the attempt uses `populate_existing` and a 5-second `SET LOCAL lock_timeout`. A unique violation other than the idempotency key is no longer reported as an idempotency conflict. FAILED to PENDING invalidates the dashboard cache.
- Input bounds: stock up to 1,000,000,000, line quantity up to 1,000,000, at most 100 lines, an order total that fits `NUMERIC(14,2)`, trimmed text with length limits and no control characters, bounded search parameters, and page numbers up to 100,000. Violations return 422 in the error envelope, including input that holds a lone UTF-16 surrogate.
- Request guard: an ASGI middleware checks the Host header, the origin of state-changing browser requests, the body size (1 MiB), and NUL characters in query parameters. Nginx answers only `localhost` and `127.0.0.1`. This is not authentication.
- RabbitMQ: `hostname: rabbitmq` fixes the node name so the durable queue survives a container recreate. Existing volumes keep their old node directories. A message queued under an old generated node name is not visible to the new node and is recovered by redispatch. Nothing is migrated or deleted.
- Test isolation: Pytest runs in Compose project `commerse-os-test`, not inside the demo project. The worker has a health check. `scripts/wait-for-stack.sh` waits with a time limit for the API (PostgreSQL and RabbitMQ), the frontend, and a `healthy` worker. Every Makefile target that deletes volumes refuses the demo project name. Cypress infrastructure tasks require `COMMERSE_E2E_PROJECT` and check that the base URL is served by that project before they stop or start its broker.
- Images: the production frontend build sets `CYPRESS_INSTALL_BINARY=0`. The backend image removes the base image's unused pip and installs with `uv sync --locked`. Image tags carry `COMMERSE_IMAGE_PREFIX`, so disposable projects never overwrite the demo's tags.
- Frontend: SKU validation matches the API pattern. Order creation locks the form after an ambiguous response until the user retries or confirms abandonment. Dispatch copy is shown only while an order can still be redispatched. Order detail never polls an errored query. Money parsing never throws. The mobile drawer and dialogs manage focus, and a route change moves focus to the new page heading. Once a key has been sent, a changed payload is never sent under it after a conflict or an ambiguous response. A create request that settles after the user left the page and started another order clears or rewrites the stored submission only if it still holds that request's key; a late success otherwise shows a notice with the saved order's number. Accepted for v0.1.0: after leaving and returning during a request, a retry of that order is ignored until the request settles; the key is unchanged.
- Seed history: every generated timestamp falls before the current day.
- Worker logs: `worker_hijack_root_logger=False` keeps the shared log formatter, so worker lines carry the same `order_id` and `attempt` fields as the API.
- Tests: a deterministic test holds the same idempotency key in a second session, so the unique-violation branch of order creation is exercised on every run instead of by thread timing.

## Mandatory versus optional

Mandatory: catalog and orders, PostgreSQL, migrations, seed, RabbitMQ 4.4, Celery, publisher confirms, atomic idempotent stock processing, attempt-scoped failure handling, Redis dashboard cache with a database fallback, the acceptance checks above, frontend typecheck and production build, one-command Compose, README, and architecture doc.

Optional, cut in this order: theme switch, extra charts, advanced activity filters, URL-synced table state, animation.

## Risks

- Commit-then-publish can leave `PENDING` orders, and an uncertain confirm may already have queued the message. Mitigation is idempotent processing, dispatch events, and redispatch. This remains a documented POC limit.
- Worker-loss redelivery resets Celery's retry counter. The database attempt cap stops the loop only after PostgreSQL accepts that write.
- Deadlocks if product locks are unordered. Mitigation is `ORDER BY id` and a short lock timeout.
- Seed drift if historical movements are applied again on boot. Mitigation is a final-state insert plus a persistent seed marker.
- First Docker build is slow. Healthchecks, `init`, and image-contained code keep Docker Desktop startup ordered afterward.
- Time. Optional UI is dropped before any mandatory workflow.

## Assumptions

- Reviewers run Docker Desktop or an equivalent Compose v2 engine on ARM64 or AMD64.
- Demo data, company names, and customers are fictional.
- Display currency formatting is USD-style grouping of the stored decimal. There is no FX or tax.
- A single warehouse and a single operator are implied by the omitted auth model.
- Manual adjustments of archived products are allowed and audited. Archived products cannot be added to new orders.

## Timebox

The supervised budget remains about 8–10 hours. The vertical slice order is Compose and database init, then catalog and inventory, then order creation and asynchronous processing, then the functional React UI, then critical correctness tests and documentation. The frontend stays polished enough for a portfolio screenshot. Optional UI is the only planned cut.

## Verification record

Verified revision: `168baf64e3b8c0fc39b2b626b0eefb24599493e5` (4 Dec 2026). The commit after it adds only this record. Every release gate and runtime probe below, unless marked otherwise, ran on a fresh `git clone` of that revision, in disposable Compose projects (`commerse-os-m5b-*`) with their own ports, volumes, and image tags. The `commerse-os` and `commerse-os-cypress` projects were not touched; a read-only snapshot of both matched the one taken before the remediation began.

### History rewrite before publication

Before the first push, the author and committer email of the 16 local commits after the published `be09eef` was changed to the owner's personal address with `git filter-branch --env-filter`, limited to `origin/main..main`. Each commit kept its tree, message, order, names, and timestamps, so the SHAs changed and the content did not. `be09eef` is unchanged and `main` remains a fast-forward of it. Earlier records named `24aa900` (now `ac561ee`, the audited revision) and `ca35e60` (now `4001067`, the previous verified code revision). The message of `ca99bde` still quotes the old `ca35e60`; messages were left exactly as written.

### Release gates

| Check | Command | Result |
| --- | --- | --- |
| Clean install, ESLint, `tsc --noEmit`, Cypress `tsc`, Vitest, production build on Node 22.23.5 / npm 10.9.9 | `npm ci`, `npm run lint`, `npm run typecheck`, `npx tsc --noEmit -p cypress/tsconfig.json`, `npm test`, `npm run build` (container `node:22.23.5-bookworm`, `CYPRESS_INSTALL_BINARY=0`) | exit 0; Vitest 8 files, 51 tests passed |
| Locked Python install, Ruff | `uv sync --locked --group dev`, `ruff check .`, `ruff format --check .` | exit 0; 64 files formatted |
| Backend static type check | none configured | NOT RUN |
| Compose configuration | `make compose-config` | exit 0 |
| Pytest on PostgreSQL, RabbitMQ unreachable | `make test-backend TEST_PROJECT=commerse-os-m5b-test` | exit 0; 99 passed, 1 skipped (the live broker test, which runs in `make e2e`) |
| All local gates on the host (Node 25.1.0) | `make check TEST_PROJECT=commerse-os-m5b-check` | exit 0; Pytest 99 passed, 1 skipped; Vitest 51 passed; build ok |
| Live broker and separate worker, Cypress API, Cypress browser | `make e2e E2E_PROJECT=commerse-os-m5b-e2e` (ports 3500, 8500, 15677) | exit 0; `tests/broker/test_live_path.py` 1 passed through a real RabbitMQ and a separate Celery worker; Cypress API 4 of 4 and browser 6 of 6 passed with no retries |
| Cypress smoke (read-only) against that isolated stack | `npm run cy:smoke` with `CYPRESS_BASE_URL=http://127.0.0.1:3500` | exit 0; 1 of 1 passed |
| Workflow syntax | `actionlint` 1.7.12 | exit 0 |
| Action references | `git ls-remote` of each pinned tag | 6 of 6 resolve to the pinned commit SHAs |
| Documentation links | link and anchor checker over all tracked Markdown | 0 broken outside `.cursor/plans/`, including the release note's links to the `v0.1.0` tag, checked against the local files. The frozen approved plan there has 19 links written relative to the workspace root and is left unchanged. |

### Runtime probes

- Clean checkout (`make clean-start`, project `commerse-os-m5b-smoke`, no `.env`): exit 0. The seed loaded 55 products, 100 orders, and 154 movements, recorded the `demo_dataset_v1` marker, and wrote no row dated today or later. `/health/ready`, `/docs`, and the web root returned 200.
- Seed after a rename: `LMP-HARBOR-005` was renamed to `LMP-HARBOR-006` through the API and the stack was restarted. `init` exited 0 with "demo seed already applied", and there were still 55 products and 100 orders. On `ac561ee` the same steps made `init` fail on `products_pkey` (recorded earlier the same day).
- RabbitMQ recreate: with the worker stopped, a new order was queued (`orders 1`) on node `rabbit@rabbitmq`. After the broker container was recreated with the same volume, the queue still held 1 message on `rabbit@rabbitmq`. After the worker started, the order was `CONFIRMED` once: stock 113 to 110, 1 movement, 1 confirmation event. On `ac561ee` the node name changed on recreate and the queue was lost (recorded earlier the same day).
- Not repeated in this run (recorded earlier the same day on the remediation working tree): the paused broker returned `uncertain` after 6.34 s and redispatch then confirmed the order once; the request guard refused a foreign Host and a cross-site state change and accepted a same-origin create; Cypress refuses to touch a broker for an unset, malformed, or mismatched `COMMERSE_E2E_PROJECT`. The IPv6 Host parsing and the Cypress project-name rule changed after those probes and are covered by `backend/tests/test_guard.py` and a refused Cypress run.

### Mutation tests

Backend, in a disposable copy of the clone: `populate_existing` was removed from the worker's order lock (`backend/app/modules/orders/processing.py`). Exit 2. The two stale-object tests failed for the business reason they guard:

- `test_second_apply_after_confirm_does_not_deduct_again`: "stock was deducted twice".
- `test_stale_worker_cannot_reject_a_confirmed_order`: "a confirmed order was overwritten".

`test_manual_adjustment_and_processing_never_oversell`, which does not depend on that line, passed. On the unmodified clone all three passed (exit 0).

Frontend, in the clone: `CreateOrderPage.tsx` from `ca99bde`, before the late-settle fix, failed both cases of "keeps a newer order's key when an abandoned request settles late" (exit 1). A separate check in the working tree removed only the late-success notice, and the accepted case failed. With the fix all 51 Vitest tests pass.

### Dependency, image, and secret scans

pip-audit, npm audit, and Trivy ran on 4 Dec 2026 against revision `4001067`. They were not repeated, because nothing they read changed: `git diff --quiet 4001067 168baf6` over `backend/uv.lock`, `backend/pyproject.toml`, `frontend/package.json`, `frontend/package-lock.json`, both Dockerfiles and `.dockerignore` files, every Compose file, `frontend/nginx.conf`, and the workflow reports no difference. The images were built with `--pull`.

- pip-audit 2.10.1 on the exported `uv.lock`: 0 known vulnerabilities (41 runtime packages, 53 with dev tools).
- `npm audit --package-lock-only`: 0 vulnerabilities (497 packages).
- gitleaks 8.30.1, run for this record: 0 findings in the 19 commits reachable from `main` (through `168baf6`) and 0 in the working tree.
- Trivy 0.76.2, misconfiguration: DS-0002 (the Nginx image starts as root; its worker processes drop privileges) is accepted for this local demo. DS-0026 (no Dockerfile `HEALTHCHECK`) does not apply, because Compose defines the health checks.
- Trivy 0.76.2, images: every remaining finding is an operating-system package in an official base image, or a Go binary inside the PostgreSQL image. The application's Python and npm dependencies have none.

| Image | Findings | With a fixed version |
| --- | --- | --- |
| backend (Debian 12) | 283: 2 critical, 28 high | 11 |
| frontend (Alpine, Nginx) | 33: 13 high | 33 |
| PostgreSQL 16.16-alpine | 101: 1 critical, 39 high | 101 |
| RabbitMQ 4.4.1-management-alpine | 28: 7 high | 28 |
| Redis 7.4.12-alpine | 28: 7 high | 28 |

The base images are already the newest patch tags within their major versions. The fixes that exist are in newer distribution packages, not in newer image tags. The images do not run `apk upgrade` or `apt-get upgrade`, so builds stay reproducible. The README lists this as a limitation.

### Hosted CI

The first hosted run, on `532cdea` (4 Dec 2026), passed Backend quality and Frontend quality. Full stack and Cypress started the stack, passed the live broker test, Cypress smoke, and Cypress API 4 of 4, then failed one browser test on both attempts: "keeps the order and retries dispatch after the isolated broker returns" found "Dispatch uncertain" where it expects "Dispatch failed".

The run's diagnostics show the cause. After the broker container stopped, the runner's Docker Engine answered the name `rabbitmq` with EAI_AGAIN, "Temporary failure in name resolution", and the API classified the publish 0.2 s after saving the order, well inside the 8-second budget. Docker Desktop answers EAI_NONAME, "Name or service not known", which the publisher already treated as a definite failure, so the test passed locally. Kombu raises the error as `OperationalError` chained from the `socket.gaierror`, so the type check missed it and the wording did not match. A name that does not resolve means no connection was made and nothing was queued, so the publisher now follows the exception's cause chain to the socket error. `backend/tests/test_publishing.py` raises each socket error through kombu's own wrapper. On the previous publisher its EAI_AGAIN case fails; with the fix all five cases pass, and a reset connection or a timeout is still `uncertain`.
