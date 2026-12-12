# Architecture

commerse-os is a local modular monolith. The API and the Celery worker are separate processes built from one backend image. PostgreSQL is the source of truth. RabbitMQ delivers order-processing tasks. Redis caches the dashboard summary for 30 seconds.

This is a functional proof of concept. It does not provide exactly-once delivery, and it is not a certified production system.

## System

```mermaid
flowchart TD
  browser[Browser]
  nginx[Nginx]
  api[FastAPI]
  mq[RabbitMQ]
  worker[CeleryWorker]
  pg[PostgreSQL]
  redis[Redis]

  browser --> nginx
  nginx --> api
  api --> pg
  api -->|publish after commit| mq
  mq --> worker
  worker --> pg
  api --> redis
  worker --> redis
```

## Successful order

```mermaid
sequenceDiagram
  participant UI as Client
  participant API as FastAPI
  participant DB as PostgreSQL
  participant MQ as RabbitMQ
  participant Worker as CeleryWorker

  UI->>UI: Keep one idempotency key
  UI->>API: POST /api/v1/orders
  API->>DB: Save PENDING order and items
  API->>DB: Commit
  API->>MQ: Publish orders.process_order to queue orders
  MQ-->>API: Publisher confirm
  API-->>UI: 202 dispatch confirmed
  MQ->>Worker: Deliver task
  Worker->>DB: Lock and reload the order, then lock products
  Worker->>DB: Deduct stock and set CONFIRMED
  Worker->>DB: Commit
  UI->>API: Poll until the status is terminal
```

The publisher confirm means the broker accepted the message. It does not mean the worker has finished.

## Order status

```mermaid
flowchart TD
  pending[PENDING]
  confirmed[CONFIRMED]
  rejected[REJECTED]
  failed[FAILED]

  pending -->|stock available| confirmed
  pending -->|stock or product unavailable| rejected
  pending -->|technical retries exhausted| failed
  failed -->|retry| pending
  pending -->|redispatch| pending
```

`CONFIRMED` and `REJECTED` are not redispatched. A stale failure cannot overwrite them.

## Duplicate delivery

RabbitMQ delivery is at-least-once. The worker locks the order row with `populate_existing`, so SQLAlchemy reloads the committed status instead of reusing a stale identity-map object. The regression tests keep a strong reference to the row between the two locks. SQLAlchemy's identity map holds objects weakly, so without that reference garbage collection could hide the bug. Removing `populate_existing` from the order lock makes three of those tests fail. Processing continues only while the order is `PENDING` for the message's `dispatch_attempt`. A second delivery sees a terminal status or a newer attempt and does not deduct stock again.

## Publication failure

The order transaction commits before publication. If the broker is down, the order stays `PENDING`, the response says `failed` or `uncertain`, and an order event records that outcome. Each publish waits at most 3 seconds for the broker confirm, inside an 8-second budget for the whole call. If the outcome is known but the event cannot be written (for example, a worker holds the row lock), the response still reports the outcome and says it was not recorded. If the dispatch attempt cannot be advanced, nothing is published and the response says `not_dispatched`. Each attempt is committed before it is published, so a later read of an order whose current attempt has no recorded result reports `uncertain`. `POST /api/v1/orders/{id}/retry` advances the attempt and publishes again. There is no transactional outbox. A crash after commit and before a confirmed publish can leave a pending order with no message until someone retries it.

RabbitMQ runs with a fixed hostname, so its node name stays `rabbit@rabbitmq` and the durable `orders` queue on the volume survives a container recreate. A message already in the queue is still delivered once the worker returns.

## Request guard

The API has no authentication. A small ASGI middleware runs before routing:

- A Host header other than `localhost`, `127.0.0.1`, or `api` returns 400. This blocks DNS-rebinding pages. Nginx answers only `localhost` and `127.0.0.1` and closes other connections without a response.
- A `POST`, `PUT`, `PATCH`, or `DELETE` from a browser must be same-origin. A cross-site `Sec-Fetch-Site`, or an `Origin` that does not match the Host, returns 403. Clients that send neither header, such as curl and the tests, are not affected.
- A body over 1 MiB returns 413, whether or not it declares a Content-Length.
- A NUL character in a query parameter returns 422, because PostgreSQL rejects NUL in text.

All of these use the `{code, message, details}` error envelope. Pydantic models trim text, bound lengths, and reject control characters. Quantities, stock, adjustments, and order totals have upper bounds below the database column limits, so invalid input gets a 4xx response instead of a database error and never leaves a partial record.

## Seed

`init` runs `alembic upgrade head` and then the seed. The seed takes a PostgreSQL advisory lock and records `demo_dataset_v1` in `seed_history` in the same transaction as its rows. Later starts see the marker and insert nothing, even if seeded products were renamed, edited, or archived. A database seeded before the marker existed is recognised by the fixed id of the Harbor Signal Lamp and only gets the marker. Every historical timestamp falls before the current day.

## Back office

```mermaid
flowchart LR
  Browser[React back office] --> Nginx
  Nginx --> API[FastAPI]
  API --> DB[(PostgreSQL)]
  API --> Redis[(Redis cache)]
```

Nginx serves the SPA and proxies `/api/` and `/health/`. Routes are `/`, `/products`, `/orders`, `/orders/new`, `/orders/:id`, and `/activity`. TanStack Query is the server cache. Forms use React Hook Form and Zod. The browser keeps one idempotency key per logical order in `sessionStorage` and reuses the original payload after a network failure. A new key is created only when the user confirms a new order. Order detail polls `PENDING` every 1 second for 15 seconds, then every 3 seconds, and stops near 60 seconds or on a terminal status. It does not poll while the document is hidden, and it never polls an order that failed to load, such as an unknown id. When a hidden tab becomes visible again, a pending order is fetched once and the 60-second window restarts. Dispatch `confirmed` is shown as "Broker accepted". A dispatch event from an older attempt is not presented as the result of the current attempt. Dashboard numbers can lag PostgreSQL by the 30-second Redis TTL. `GET /api/v1/activity` returns only persisted events joined to the order number.

## Failure recovery

```mermaid
flowchart TD
  commit[Order committed PENDING]
  publish{Publish outcome}
  pending[PENDING order remains]
  retry[POST /api/v1/orders/id/retry]
  worker[Worker processes the original order]

  commit --> publish
  publish -->|failed or uncertain| pending
  pending --> retry
  retry --> worker
```

The same order id, item snapshots, and idempotency key stay in place. A duplicate delivery after recovery does not deduct stock twice.

## Continuous integration

```mermaid
flowchart LR
  backend[Backend job]
  frontend[Frontend job]
  stack[Disposable Compose project]
  cypress[Cypress and live broker test]

  backend --> pytest[Pytest on PostgreSQL]
  frontend --> npm[npm ci, lint, types, Vitest, build]
  stack --> cypress
```

GitHub Actions runs three jobs on pull requests and pushes to `main`, and on manual dispatch. Actions are pinned to commit SHAs. The backend job uses the locked uv environment and PostgreSQL and Redis service containers. The frontend job skips the Cypress binary download. The integration job validates the Compose files, starts Compose project `commerse-os-cypress`, and waits with a time limit until the API reports PostgreSQL and RabbitMQ, the frontend answers, and the worker's health check is `healthy`. It then runs the real worker path and the Cypress suites, uploads service logs on failure, and always deletes that project's volumes. There is no deployment job. Hosted Actions has not been executed until the repository is pushed.
