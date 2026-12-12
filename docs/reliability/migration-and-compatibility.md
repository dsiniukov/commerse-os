# v0.2.0 migration and compatibility plan

Status: approved plan for v0.2.0 (V02-M01, 13 Dec 2026). Owner decisions D4 (legacy recovery) and D13 (retention) are approved with the safeguards below. Nothing here has run yet. Each step names the milestone that implements and verifies it.

## Principles

- Alembic migrations change schema only. They never change order status, attempts, stock, prices, keys, or events. Business-state recovery is a separate service function with its own tests.
- No existing row is updated or deleted by the upgrade, except one case: `orders.dispatch_attempt` moves from 0 to 1 (and `updated_at` changes with it) for an order that v0.1.0 never dispatched. Orders recovered by the upgrade are then processed normally, which changes their status and stock as v0.1.0 would have. Order items (price snapshots), idempotency keys, fingerprints, totals, products, stock, inventory movements, and existing order events are preserved byte for byte. The audit history is append-only.
- Every migration upgrades and downgrades cleanly on an empty database and on a seeded v0.1.0 database (test R-06).
- The upgrade is rehearsed on a copy in a disposable Compose project (R-37) before anyone runs it on a real demo volume. The demo project `commerse-os` is never used for tests, lab runs, or rehearsals. `docker compose down -v` on it stays forbidden without owner approval.

## Schema changes by milestone

| Milestone | Migration | Change | Downgrade |
| --- | --- | --- | --- |
| M02 | `0003_outbox_events` | New table `outbox_events` (columns in [ADR 0005](../adr/0005-transactional-outbox.md)). Check constraints. `UNIQUE (order_id, event_type, dispatch_attempt)`. A partial unique index: one live (`PENDING` or `IN_FLIGHT`) event per order. Partial indexes on due `PENDING` events and on `IN_FLIGHT` leases. Indexes on `order_id` and `(status, created_at)`. No change to existing tables. | Drop the table. Safe while no code reads it. |
| M03 | `0004_outbox_relays` | New table `outbox_relays` (relay heartbeat: `relay_id`, `hostname`, `started_at`, `last_seen_at`, counters) | Drop the table |
| M04 | `0005_processing_failures` | New table `processing_failures` (columns and unique keys in [ADR 0008](../adr/0008-dead-letters-failure-registry-and-replay.md)) | Drop the table |
| M05, M06 | none planned | The Event Management API and metrics read existing tables | none |

No column is added to `orders`, `order_items`, `order_events`, `products`, `inventory_movements`, or `seed_history`. New `order_events.event_type` values need no migration, because the column is free text. The new values are `dispatch_requested`, `dispatch_dead`, `dispatch_superseded` (written by the relay's staleness check; redispatch and replay list superseded events in their own event), `order_replayed`, and `legacy_dispatch_recovered`.

## Legacy `PENDING` order recovery (M03)

v0.1.0 can leave `PENDING` orders with no message. Windows P1 to P4 leave no confirmed dispatch, and recovery republishes them. Windows C1 to C3 and X3 lose a message after its dispatch was confirmed; those orders are backfilled and found by the detector (FM-15), not republished. After M03, the relay publishes only outbox events, so every `PENDING` order needs an outbox event for its current attempt.

The service function `recover_legacy_pending(session, *, older_than, dry_run)` and the command `python -m app.scripts.recover_pending [--dry-run]` select `PENDING` orders that have **no outbox event for their current `dispatch_attempt`**. Each order is handled in its own short transaction:

1. Lock the order `FOR NO KEY UPDATE` with a 5-second `lock_timeout`.
2. Recheck that the order is still `PENDING` and still has no event for the current attempt.
3. Act on the latest v0.1.0 dispatch event for that attempt:

| Legacy state | Action | New dispatch attempt? | Republished? |
| --- | --- | --- | --- |
| `PENDING`, `dispatch_attempt = 0` (P1: never dispatched) | Set attempt 1. Insert an outbox event (`origin = legacy_recovery`, `PENDING`) and `legacy_dispatch_recovered`. | 0 → 1 only. This is the attempt v0.1.0 should have made. | Yes |
| `PENDING`, attempt N ≥ 1, latest dispatch event for N is `dispatch_failed` (P3: definitely not queued) | Insert an outbox event for **attempt N** (`legacy_recovery`, `PENDING`) and `legacy_dispatch_recovered`. | No | Yes, attempt N |
| `PENDING`, attempt N ≥ 1, `dispatch_uncertain` or no dispatch event (P2, P4) | Same as above, for attempt N | No | Yes, attempt N. If the original copy exists, both carry attempt N, and the second delivery is skipped as terminal. |
| `PENDING`, attempt N ≥ 1, `dispatch_confirmed` for N | Insert an outbox event for attempt N with `status = PUBLISHED`, `published_at` set to that event's time, and `origin = legacy_backfill`. No order event. | No | No. The original message is trusted. If it was lost (C1 to C3, X2), the detector reports `stuck_processing` after the threshold, and the operator follows the runbook. |
| `FAILED`, `CONFIRMED`, `REJECTED` | Never touched. `FAILED` stays an operator decision. | No | No |

### Safeguards (D4)

- **Eligibility.** Recovery and the periodic sweep select only orders that are `PENDING`, have **no `outbox_events` row of any status for their current `dispatch_attempt`**, and are older than 60 seconds. Every v0.2.0 code path writes the outbox event in the same transaction as the attempt it belongs to, so only rows written by v0.1.0 code can match. Each run handles at most 100 orders, oldest first.
- **No redispatch of v0.2.0 orders.** An order whose current-attempt event exists, in any status, is never selected. That includes an order whose event is `PUBLISHED` and whose processing outcome is unknown: it belongs to the detector, which only reports `stuck_processing` (D5), and to an operator. Recovery never changes an existing outbox event.
- **A positive attempt is not proof of publication.** Only a recorded `dispatch_confirmed` for attempt N leads to a backfill. `dispatch_failed`, `dispatch_uncertain`, or no dispatch event for N leads to a republish of attempt N.
- **Publication is not processing.** A backfilled `PUBLISHED` event means only that RabbitMQ once accepted the message. The order stays `PENDING` until the worker commits a terminal status. If the message was lost, the detector reports it (D5).
- **Transactional.** Each order is handled in one transaction: the lock, the recheck, the attempt change (0 → 1 only), the outbox insert, and the order event. It commits together or not at all.
- **Preserved.** Order ids, idempotency keys and fingerprints, item price snapshots, totals, and existing order events are never updated. Recovery never touches `products` or `inventory_movements`; stock changes only through the worker's guarded transaction. The audit history is append-only.

- **Idempotent.** After a successful run, every `PENDING` order has an outbox event for its current attempt, so a second run selects nothing. The `UNIQUE (order_id, event_type, dispatch_attempt)` constraint makes a duplicate logical event impossible, even with two concurrent runs. The loser gets a unique violation and skips the order. Test R-15 runs recovery twice and concurrently.
- **Restart-safe.** It uses one transaction per order. A crash mid-run leaves completed orders done and the rest for the next run.
- **No unnecessary attempts.** Recovery never advances an attempt that already exists. It reuses attempt N, so it never invalidates a message that may still be valid.
- **Existing RabbitMQ messages.** A v0.1.0 message for attempt N is still valid. Either it is processed first, and the recovered copy is then skipped as terminal, or the recovered copy wins, and the old message is skipped. A v0.1.0 message for an older attempt is skipped as stale, as today.
- **No stale overwrite.** The worker processes only `PENDING` at the message's attempt, under the order row lock. Recovery itself only inserts dispatch requests.
- **Where it runs.**
  1. `init` runs it after `alembic upgrade head` and the seed, so the stack starts consistent.
  2. The relay's detector loop runs the same sweep every 30 seconds for orders older than 60 seconds. This catches an order that an old v0.1.0 API wrote during an in-place upgrade. In steady state it finds nothing, because the v0.2.0 API always writes the outbox event atomically.
  3. An order the sweep cannot handle (lock timeout, unexpected state) is registered as `undispatched_pending`.
- **Edge case.** An order whose `processing_attempts` already reached the cap (4) for attempt N is marked `FAILED` when the republished message arrives, with a registry entry. The operator can redispatch it, which resets the counter. This matches v0.1.0 cap semantics.

The seed is unaffected. It inserts only `CONFIRMED` and `REJECTED` history.

## Upgrade procedure from v0.1.0 (documented in the README in M08)

Run it first on a copy in a disposable project (R-37). The owner performs the Git steps.

1. **Back up** the demo database. Write it outside the repository, or under an ignored path:

   ```bash
   docker compose exec -T postgres pg_dump -U commerse -d commerse -Fc > ~/commerse-v0.1.0.dump
   ```

2. **Stop intake.** Stop the frontend and the old API so no new v0.1.0 orders are written:

   ```bash
   docker compose stop frontend api
   ```

3. **Let the old worker drain the queue.** Wait until `orders` shows 0 ready and 0 unacknowledged messages, or for at most about 2 minutes. Messages left behind are safe, because the v0.2.0 worker accepts them and applies the same guards.

   ```bash
   docker compose exec rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged consumers
   ```

4. **Stop the old worker:**

   ```bash
   docker compose stop worker
   ```

5. **Update the checkout to v0.2.0.** This is the owner's Git step.
6. **Build and start:**

   ```bash
   docker compose up --build -d
   ```

   `init` runs the migrations, the seed (no-op), and legacy recovery, then exits. Then `outbox-relay`, `worker`, `api`, and `frontend` start.
7. **Verify:**
   - `make smoke` passes.
   - `/health/ready` shows `relay: ok` and `dead_letter: configured`.
   - `make e2e-smoke` passes.
   - The `init` log line `legacy order recovered` gives counts per category.
   - After the threshold, the Events page (or SQL before M05) shows no `undispatched_pending` entries.

If steps 2 to 4 are skipped, and `docker compose up --build` runs directly over a running v0.1.0 stack, correctness still holds. Old containers may run until Compose recreates them, and an order they write is picked up by the relay's periodic sweep. The stop-first procedure is still the recommended path, because it makes the queue state observable before the switch.

**Rollback:** stop the v0.2.0 stack, restore the dump into a v0.1.0 checkout with `pg_restore --clean`, and start v0.1.0. Outbox history is lost. Rehearse it in a disposable project only.

## Messages already in RabbitMQ (M03)

- The task name `orders.process_order` and its kwargs `{order_id, dispatch_attempt}` do not change. A v0.1.0 message is processed by the v0.2.0 worker exactly as before.
- v0.2.0 adds metadata only in headers: `commerse_event_id`, `commerse_event_type`, `commerse_schema_version`, and `correlation_id`. The task id equals the outbox event id. A message without these headers is a legacy message (schema version 0) and is accepted.
- The task signature gains `**_extensions`. An unknown `commerse_schema_version` above the supported maximum is rejected to the dead-letter queue (once it is configured, M04).

## RabbitMQ topology change (M04)

Changing the arguments of an existing durable queue causes `PRECONDITION_FAILED` when a client redeclares it. v0.2.0 therefore adds no queue arguments to `orders`.

- The relay ensures, at startup and on reconnect:
  - the `orders.dlx` direct exchange;
  - the durable `orders.dead` queue and its binding;
  - a policy `commerse-orders-dlx` on `^orders$` that sets `dead-letter-exchange` and `dead-letter-routing-key`.
- The policy is set through the management HTTP API on the internal network, with the existing demo user, the standard-library HTTP client, and a 5-second timeout. It is an idempotent `PUT` (D6).
- Policies apply to existing queues, including a v0.1.0 durable `orders` queue, without a redeclare (R-27).
- The worker's declaration stays `Queue("orders", durable=True)` with no arguments.
- If the policy cannot be applied, the relay retries with backoff and keeps publishing. `/health/ready` reports `dead_letter: unconfigured`.

## API compatibility

Paths, methods, request bodies, and the error envelope are unchanged, except for one additive optional body field. **Request idempotency is unchanged.** Same key and payload returns 200 with the existing order. Same key with a different payload returns 409 `idempotency_conflict`. Concurrent same-key creates produce one order and one outbox event (R-14).

Intentional contract changes:

| Surface | v0.1.0 | v0.2.0 | Kind |
| --- | --- | --- | --- |
| `POST /api/v1/orders` (new order) | 202 after a publish of up to 8 s. `dispatch.status` is `confirmed`, `failed`, `uncertain`, or `not_dispatched`. | 202 after one commit. `dispatch.status` is `queued`, `attempt` is 1. No broker contact. | Behavior change (D1) |
| Order `events` on a new order | `order_created`, then a dispatch outcome | `order_created`, `dispatch_requested`. `dispatch_confirmed` follows asynchronously. | Behavior change |
| `POST /api/v1/orders` (idempotent replay) | 200, derived projection | 200, derived projection (may use new values) | Unchanged |
| `POST /api/v1/orders/{id}/retry` | Advances the attempt and publishes within 8 s | Advances the attempt, supersedes the live event, and inserts a new outbox event in one transaction. 202 `queued`. Optional body `{"expected_dispatch_attempt": n}` returns 409 `stale_dispatch_attempt` on mismatch. | Behavior change plus an additive field. Status codes are unchanged (202, 404, 409, 503), and 409 gains one code. |
| `dispatch.status` values | `confirmed`, `failed`, `uncertain`, `not_dispatched` | Adds `queued`, `publishing`, `retrying` (D2) | Additive. Legacy values remain only for orders with no outbox event for their current attempt (untouched `FAILED` and terminal v0.1.0 orders). |
| `order_events.event_type` | 8 types | Adds 5 (listed above) | Additive |
| New endpoints (M05) | none | `GET /api/v1/events`, `GET /api/v1/events/{id}`, `POST /api/v1/events/{id}/requeue`, `GET /api/v1/events/stats`, `GET /api/v1/failures`, `GET /api/v1/failures/{id}`, `POST /api/v1/failures/{id}/replay`, `POST /api/v1/failures/{id}/resolve`, `POST /api/v1/failures/{id}/ignore` | New. Same request guard, envelope, and pagination. |
| `GET /metrics` (M06) | none | Prometheus text on the API port. Not proxied by Nginx. | New |
| `/health/ready` | `postgres`, `redis`, `rabbitmq` | Adds `relay` and `dead_letter` details | Additive. Readiness still depends only on PostgreSQL. |
| `X-Request-ID` (M06) | none | Echoed or generated | Additive |

## Frontend compatibility

- `DispatchStatus` gains `queued`, `publishing`, and `retrying` in M03, the same milestone as the API change, so the UI never receives a value it cannot render.
- A committed 202 is definitive on the create page. A network failure or a 5xx with no body is still ambiguous. Idempotency-key reuse and the form lock are unchanged.
- Polling is unchanged: every 1 s for 15 s, then every 3 s, stopping at 60 s.
- The redispatch button sends `expected_dispatch_attempt`.
- The Events route and sidebar entry arrive in M05.

## Compose and image changes

- **New Compose service `outbox-relay`**, built from the existing backend image: `python -m app.modules.outbox.relay`.
  - It depends on healthy PostgreSQL and RabbitMQ and on `init` completing.
  - It has `restart: unless-stopped`, `stop_grace_period: 30s`, and a heartbeat health check.
  - It is not a new infrastructure technology. No new image, broker, database, or runtime dependency is added.
- `init` gains the legacy recovery step (M03).
- New configuration with Compose defaults: `COMMERSE_OUTBOX_BACKOFF_MAX_SECONDS=60`, `COMMERSE_OUTBOX_UNCLASSIFIED_LIMIT=5`, `COMMERSE_OUTBOX_MAX_MESSAGE_BYTES=131072` (M03; semantics in [ADR 0006](../adr/0006-outbox-relay.md#configuration-d3-confirmed-values)), `COMMERSE_STUCK_PROCESSING_SECONDS=300`, `RABBITMQ_MANAGEMENT_URL=http://rabbitmq:15672` (M04). `LOG_FORMAT` arrives in M06.
- Image tags and versions move from `0.1.0` to `0.2.0` only in M08 (D12).
- **New disposable Compose project `commerse-os-lab`** with overlay `compose.lab.yaml` (M07). It publishes lab-only ports on `127.0.0.1` and runs a second relay replica. It is guarded by `require_disposable`.

## Rollback

- **Before M03:** downgrade migrations and redeploy the v0.1.0 image. Nothing reads the new tables.
- **After M03:** the v0.1.0 image ignores outbox events, so orders whose events were not yet published need a manual retry under v0.1.0. Prefer restoring the pre-upgrade dump.
- The RabbitMQ policy and `orders.dead` are harmless to v0.1.0.

## Data retention

`outbox_events`, `processing_failures`, and `outbox_relays` are kept indefinitely in v0.2.0 (D13, approved). v0.2.0 implements no automatic purge, archive, or destructive cleanup.

**Known limitation:** storage grows without bound. At demo volumes this is negligible. Configurable retention and archival are on the [roadmap](../roadmap.md#candidates-after-v020).

No code path may depend on the history being small:

- The relay claims at most 20 due events per cycle through the partial index on due `PENDING` rows. Reclaims use the partial index on `IN_FLIGHT` leases.
- The detector and legacy sweep handle at most 100 orders per cycle, through indexed predicates.
- Event Management list endpoints use the v0.1.0 pagination envelope with `page_size` of at most 100, filters backed by indexes, and a stable order (`created_at` or `last_seen_at`, then `id`). No endpoint returns an unbounded list.
- Stats and `/metrics` use SQL aggregates (`COUNT`, `MIN`, `MAX`) over indexed predicates. No row set is loaded into application memory.
- Indexes: `outbox_events` as in [ADR 0005](../adr/0005-transactional-outbox.md#event-identity); `processing_failures` on `(status, last_seen_at)`, `(kind, status)`, and `order_id`.
- Test R-48 checks these query plans on a large seeded history.
