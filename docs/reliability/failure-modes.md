# Failure modes and acceptance tests

Status: planning document for v0.2.0 (V02-M01). It describes the v0.1.0 code as audited at `61ff46f` and the behavior v0.2.0 must reach. It does not describe the running system after each milestone; [docs/architecture.md](../architecture.md) does that and is updated when behavior changes.

Related: [v0.2.0 plan](../releases/v0.2.0-plan.md), [state diagrams](state-diagrams.md), [migration and compatibility](migration-and-compatibility.md), [operator runbook](operator-runbook.md), ADRs [0005](../adr/0005-transactional-outbox.md) to [0010](../adr/0010-reliability-lab.md).

## Evidence levels

- **Verified (code)**: read in this repository at `61ff46f`.
- **Verified (library)**: read in the installed, locked library source (Celery 5.7.0, Kombu 5.7.0, py-amqp 5.4.2, SQLAlchemy 2.1.9) under `backend/.venv`.
- **Verified (test)**: an existing test proves it, and the suite passed during M01 (see the plan's verification record).
- **Assumption**: inferred, not yet proven by a test or a source read. Each assumption names the milestone whose test settles it.

## Part A: failure windows in v0.1.0

### Producer side (API request)

`create_order` commits twice before it publishes: once for the order (attempt 0) and once to advance the attempt to 1. Then it publishes from a helper thread inside the HTTP request and records the outcome in a third transaction.

| ID | Window | What happens | Recovery today | Evidence |
| --- | --- | --- | --- | --- |
| P1 | API process dies, or the database fails, after the order commit and before the attempt advance commits | `PENDING` at attempt 0. No message. Projection `not_dispatched`. | Manual retry only | Verified (code): `service.py:264-292` |
| P2 | API process dies after the attempt advance and before the publish completes | `PENDING` at attempt N, no recorded result. Projection `uncertain`. A message may or may not exist. | Manual retry only | Verified (code): `service.py:275-293`, `dispatch_for` at `service.py:59-67` |
| P3 | Broker unreachable (definite failure) | `dispatch_failed` recorded. The order stays `PENDING` after the broker returns. | Manual retry only. Nothing republishes automatically. | Verified (code and test): `publishing.py:76-88`, `test_publish_to_closed_broker_is_bounded`, Cypress "dispatch recovery" |
| P4 | Confirm timeout, socket drop after send, or the 8-second budget expires | `dispatch_uncertain`. The message may be queued. | Manual retry. A duplicate is safe because the worker skips stale attempts. | Verified (code): `publishing.py:68-88` |
| P5 | Publish thread outlives the 8-second budget | `pool.shutdown(wait=False, cancel_futures=True)` does not stop a running future. The thread can still publish after the API reported `uncertain`. A hung broker leaves one blocked thread per request. | None needed for correctness (the late message is processed or skipped). Thread growth is unbounded while the broker hangs. | Verified (code): `publishing.py:66-112` |
| P6 | Confirm received, outcome event cannot be written | The response carries the real outcome plus "not recorded". A later read shows `uncertain`. | Usually self-resolves when the worker processes the message. | Verified (code and test): `service.py:306-328`, `test_publish_accepted_but_event_not_recorded` |
| P7 | Broker slow or down | The create request waits up to 8 seconds for the broker. With Redis down, each cache delete adds up to about 1 second of connect timeout. | Not a correctness defect. User-facing latency is coupled to broker health. | Verified (code): `publishing.py:16`, `cache.py:13-20` |

### Consumer side (Celery worker)

The task claims the attempt in one transaction (`processing_attempts += 1`), applies the outcome in a second, and records an exhausted failure in a third session.

| ID | Window | What happens | Recovery today | Evidence |
| --- | --- | --- | --- | --- |
| C1 | Final technical retry fails and PostgreSQL is unreachable when the failure is recorded | `record_exhausted_failure` logs and returns. The task returns `"failed"` and the message is acknowledged. The order stays `PENDING` with no message, and its projection still says the broker accepted it. The architecture text says "a later redelivery can try again", which holds only for worker loss, not for this path. | Manual retry only. Nothing detects it. | Verified (code): `tasks/orders.py:39-43`, `processing.py:210-215` |
| C2 | `self.retry()` cannot publish the retry message (broker connection lost during retry) | Celery raises `Reject(requeue=False)`. The `orders` queue has no dead-letter exchange, so RabbitMQ discards the message. The order stays `PENDING`. | Manual retry only. Nothing detects it. | Verified (library): `celery/app/task.py:958-961` |
| C3 | Hard time limit (30 seconds) kills the child | `acks_on_timeout` falls back to `task_acks_on_failure_or_timeout=True`, so the message is acknowledged, not requeued. The order stays `PENDING` with `processing_attempts` incremented. | Manual retry only. | Verified (library): `celery/worker/request.py:609-613`, `celery/app/defaults.py:272-278` |
| C4 | Malformed message: an invalid UUID, missing kwargs, an unknown task name | `uuid.UUID(order_id)` runs before the `try`. A `TypeError` or `ValueError` fails the task and the message is acknowledged. An unknown or invalid task is rejected without requeue. Nothing reaches PostgreSQL, and with no dead-letter exchange the message is gone. | None. Only worker logs. | Verified (code): `tasks/orders.py:32`. Verified (library): `celery/worker/request.py:763-764`, `celery/worker/consumer/consumer.py:747-788` |
| C5 | Worker process lost mid-task (OOM, `kill -9`) | `task_reject_on_worker_lost=True` requeues. Celery's retry counter resets. `processing_attempts` caps the loop at 4 once PostgreSQL accepts the write. | Automatic, bounded | Verified (code): `celery_app.py:18-19`, `processing.py:61-77` |
| C6 | Duplicate delivery of the same attempt | The order row is locked with `populate_existing`. A non-`PENDING` status or a different attempt skips without touching stock. | Automatic | Verified (test): `test_duplicate_delivery_does_not_deduct_twice`, `test_second_apply_after_confirm_does_not_deduct_again` |
| C7 | Stale failure after a newer attempt or a terminal state | The guarded update ignores it. | Automatic | Verified (test): `test_stale_failure_does_not_overwrite_confirmed_order` |
| C8 | Crash between the claim commit and the outcome commit | `processing_attempts` is incremented without work. The next delivery retries. The cap bounds it. | Automatic, bounded | Verified (code): `processing.py:35-85` |

### Cross-cutting

| ID | Window | What happens | Evidence |
| --- | --- | --- | --- |
| X1 | No worker is running, but the broker is up | Orders are accepted and published, then stay `PENDING`. UI polling stops at 60 seconds. Nothing flags them. | Verified (code): no detector exists. `/health/ready` reports the broker but not consumers (`health.py`). |
| X2 | RabbitMQ volume lost or queue purged after a confirmed publish | Messages are gone. Orders stay `PENDING` with `dispatch_confirmed`. | Assumption (standard RabbitMQ behavior). Settled by the M07 lab scenario that purges the queue. |
| X3 | A message queued under an old generated node name on a pre-remediation volume | It is invisible to the fixed `rabbit@rabbitmq` node. | Verified (docs): `docs/implementation-plan.md`, pre-release remediation |
| X4 | Redis down | Order and product operations continue. Latency rises by the connect timeouts. Not a correctness window. | Verified (test): `test_dashboard_cache_hit_and_redis_loss` and the Redis-down create test |

### What already holds and must not regress

- All-or-nothing stock under row locks, ordered by product id. Verified (test): `test_competing_orders_do_not_oversell`, `test_manual_adjustment_and_processing_never_oversell`, `test_rejects_without_partial_deduction`.
- The identity-map guard (`populate_existing`) on the order lock. Verified (test and docs).
- Idempotent create, including the unique-violation race. Verified (test): `test_concurrent_identical_creates_insert_one_order`, `test_create_that_loses_the_key_race_returns_the_winner`.
- Terminal states are never overwritten. Verified (test).

## Part B: failure-mode matrix for v0.2.0

"Guarantee" states what v0.2.0 promises. Nothing here claims exactly-once delivery. Test IDs refer to Part C. Every v0.1.0 window in Part A is closed or covered by at least one row here (the "Closes" column).

| ID | Fault | v0.2.0 behavior | Guarantee | Closes | Tests |
| --- | --- | --- | --- | --- | --- |
| FM-01 | API dies at any point during create | The order, items, `order_created`, `dispatch_requested`, and the outbox event commit in one transaction, or none do. | No accepted order without a dispatch request | P1, P2 | R-01, R-07 |
| FM-02 | Broker down during create | 202 `queued` without contacting the broker. The relay retries with capped backoff. | Publication resumes automatically | P3, P7 | R-07, R-08 |
| FM-03 | Ambiguous publish (confirm timeout, socket drop after the send) | Treated as not published. Rescheduled and republished with the same task id and attempt. | At-least-once publication. The duplicate is skipped by the consumer guard. | P4 | R-16, R-18 |
| FM-04 | Relay dies after the confirm and before the fenced completion | The lease expires. Another claim republishes. | Duplicate publication. Stock deducted once. | P6 | R-09, R-18 |
| FM-05 | Relay dies after the claim and before the publish | The lease expires. The event is reclaimed. | Delay of at most the lease plus a poll interval | none (new component) | R-05, R-10 |
| FM-06 | Two relays, or a stale relay resumes after its lease expired | `FOR UPDATE SKIP LOCKED` separates claims. The claim token fences completion, so a stale update matches no row and is logged as `claim lost`. | No lost update of the outbox row. A duplicate publish is possible and safe. | none (new component) | R-03, R-04, R-11 |
| FM-07 | Publish hangs past its budget | Recorded as `uncertain` and rescheduled. A thread alive after a second budget makes the relay release its claims and exit. Compose restarts it. | Bounded thread growth. No lost event. | P5 | R-16, R-41 |
| FM-08 | Redispatch or replay while the previous event is pending or in flight | One transaction supersedes the live event, advances the attempt, and inserts the new event. A late message for the old attempt is skipped. | One live event per order (database constraint) | P2 | R-12, R-13 |
| FM-09 | Duplicate or stale delivery | Unchanged guard: order row lock plus status plus attempt | Effectively-once transition and deduction per order | C6, C7 | R-18, R-19, R-25 |
| FM-10 | Malformed or unknown-version message | `Reject(requeue=False)`, dead-lettered, registered as `poison_message`. No order is changed. Delivered once. | Not silently discarded while the dead-letter queue and PostgreSQL are intact | C4 | R-20, R-27 |
| FM-11 | Technical retries exhausted, PostgreSQL available | Guarded `FAILED` and a `processing_exhausted` entry in one transaction, then acknowledged | Visible, replayable application failure | none (now registered) | R-21 |
| FM-12 | Technical retries exhausted, PostgreSQL unavailable | `Reject(requeue=False)`, so the message is dead-lettered. The drain registers `dead_lettered` and applies the guarded `FAILED` once PostgreSQL returns. | Not lost. Recorded once PostgreSQL is back. | C1 | R-22 |
| FM-13 | The Celery retry message cannot be published | Celery's `Reject(requeue=False)` dead-letters it. The drain registers it and applies the guarded `FAILED`. | Not lost. The operator replays. | C2 | R-24 |
| FM-14 | Hard time limit | `acks_on_timeout=False` requeues. The `processing_attempts` cap (4) bounds the loop. | Not lost. Bounded. | C3 | R-23 |
| FM-15 | Published message never consumed (no worker, purged queue, lost volume) | The detector registers `stuck_processing` after `COMMERSE_STUCK_PROCESSING_SECONDS`, with queue diagnostics. No automatic attempt (D5). The runbook guides a guarded replay. | Detected and recoverable by an operator, not repaired automatically | X1, X2; legacy C1 to C3 and X3 rows (backfilled as `PUBLISHED`) | R-26, R-35, R-45 |
| FM-16 | PostgreSQL down or paused | The API returns 503 on writes, and readiness fails. Relay and worker waits are bounded by connect, lock, and statement timeouts. They back off and reconnect. Unacknowledged messages stay in RabbitMQ. | No partial state. Resumes when PostgreSQL returns. | none | R-35, R-41 |
| FM-17 | Redis down | Unchanged: cache errors are logged and ignored. The relay and worker never depend on Redis. | Orders and products keep working | X4 | existing, R-33, R-35 |
| FM-18 | Upgrade with `PENDING` v0.1.0 orders | Idempotent, transactional recovery of eligible rows only: attempt 0 → 1, otherwise the existing attempt is reused (republished, or backfilled as `PUBLISHED` only when `dispatch_confirmed` exists). | No legacy order left without a dispatch request. Orders whose v0.1.0 message was confirmed and then lost are detected by FM-15, not republished. No unnecessary attempt. Data preserved. | P1 to P4 for legacy rows | R-15, R-37, R-42, R-47 |
| FM-19 | Operator replays for a terminal order, or replays twice | 409 (`order_not_retryable`, `failure_already_replayed`). Replay is a new outbox attempt through the consumer guard. Raw dead-letter bodies are never republished. | Replay cannot deduct twice or reopen a terminal order | none (new feature) | R-29, R-30, R-44 |
| FM-20 | Permanent publication failure (envelope cannot be built, unknown type or version, missing order, body over 128 KiB, or 5 consecutive unclassified errors) | Outbox `DEAD` on the detecting claim, never rescheduled. `dispatch_dead`, a `publish_dead` entry. Dispatch status `failed`. `ERROR` log and metric. | Visible terminal failure, no retry loop. Guarded requeue or redispatch available. | none (new component) | R-40 |
| FM-21 | One event fails on every attempt (event-level nack) while others are due | Backoff pushes its `next_attempt_at` back. Event-level failures do not stop the batch. | No starvation of unrelated events | none (new component) | R-39 |
| FM-22 | Broker outage lasting minutes or hours | Unlimited transient retries, backoff capped at 60 s. `publication delayed` logs. Publication backlog metrics. `retrying` status in the order and Events UI. | Visible delay. Automatic resume. `dispatch_attempt` unchanged. | P3 | R-08, R-42, R-45, R-46 |
| FM-23 | Old v0.1.0 API or worker still running during an in-place upgrade | Additive migrations. The relay's periodic legacy sweep handles orders written by the old API. Anything it cannot handle is registered as `undispatched_pending`. | No stranded order after the switch | P1 to P4 (upgrade window) | R-43 |
| FM-24 | Operator acts on a stale view (attempt changed meanwhile) | `expected_dispatch_attempt` mismatch returns 409 `stale_dispatch_attempt`. Concurrent actions serialize on the order row. | No unintended extra attempt | none (new feature) | R-44 |

### Window-to-test map

Every v0.1.0 window from Part A, including those v0.1.0 already handles, maps to v0.2.0 rows and tests:

| Window | v0.2.0 rows | Tests |
| --- | --- | --- |
| P1 | FM-01, FM-18 | R-01, R-07, R-15 |
| P2 | FM-01, FM-08, FM-18 | R-01, R-12, R-15 |
| P3 | FM-02, FM-22 | R-07, R-08, R-42 |
| P4 | FM-03 | R-16, R-18 |
| P5 | FM-07 | R-16, R-41 |
| P6 | FM-04 | R-09 |
| P7 | FM-02 | R-07 |
| C1 | FM-12; legacy rows FM-15 | R-22, R-26 |
| C2 | FM-13; legacy rows FM-15 | R-24, R-26 |
| C3 | FM-14; legacy rows FM-15 | R-23, R-26 |
| C4 | FM-10 | R-20 |
| C5 | FM-14 (same cap) | R-23, R-35 (worker kill) |
| C6 | FM-09 | R-18 |
| C7 | FM-09 | R-25 |
| C8 | FM-14 (same cap) | R-35 (worker kill mid-transaction) |
| X1 | FM-15 | R-26, R-45 |
| X2 | FM-15 | R-35 (queue purge) |
| X3 | FM-15, FM-18 | R-26, R-37 |
| X4 | FM-17 | R-33, R-35 |

### Remaining failure modes after v0.2.0

These stay true and are documented in the README at release:

1. **No exactly-once delivery.** Publication and delivery are at-least-once. Duplicates are expected and absorbed by the consumer guard.
2. **No time bound during outages.** While PostgreSQL or RabbitMQ is down, orders wait. Transient publication retries have no count limit (D3). Backlog metrics and `retrying` status are the signal.
3. **Messages lost inside RabbitMQ** (disk loss, a manual purge, a deleted queue) are detected as `stuck_processing`, not repaired automatically (D5).
4. **Poison messages require an operator.** They are recorded and can be resolved or ignored. They are never retried automatically.
5. **The dead-letter queue lives in RabbitMQ.** A dead letter lost before the drain records it is lost. The order is still found by the detector.
6. **Unbounded redelivery** of a message that crashes the worker process before its claim commits, on a classic queue (U-3).
7. **Single PostgreSQL instance.** The outbox is only as durable as its volume.
8. **No ordering across orders.** Within an order, the attempt number decides which message is current.
9. **No authentication** on the Event Management endpoints, as for the rest of the local demo.
10. **Unbounded storage growth.** Outbox and registry rows are never purged in v0.2.0 (D13). Queries stay bounded (R-48); disk use does not.

## Part C: acceptance and reliability test matrix

Layers:

- **pytest:** PostgreSQL in project `commerse-os-test`.
- **broker:** the live RabbitMQ and separate worker in `commerse-os-cypress`. It runs inside the API container on the Compose network, so it can reach `rabbitmq:5672` and the management API.
- **lab:** the Reliability Lab in `commerse-os-lab`.
- **vitest** and **cypress:** the frontend layers.

"Existing" means a v0.1.0 test that must keep passing unchanged. "Replaces" records a v0.1.0 test whose expected behavior changes by design. The replacement must assert at least as much.

| ID | Behavior | Layer | Fault injection | Milestone |
| --- | --- | --- | --- | --- |
| R-01 | The order and outbox event commit atomically. An error after the outbox insert leaves neither. | pytest | monkeypatch a flush or commit error | M02, M03 |
| R-02 | Duplicate `(order_id, event_type, dispatch_attempt)` and a second live event per order are rejected by the database | pytest | direct inserts | M02 |
| R-03 | Concurrent claimers in separate sessions never claim the same event | pytest | threads plus barrier | M02 |
| R-04 | Completion with a stale claim token after reclaim changes nothing | pytest | lease expiry by database time | M02 |
| R-05 | An expired lease is reclaimable. An unexpired one is not. | pytest | lease manipulation | M02 |
| R-06 | Migrations upgrade and downgrade on empty and seeded v0.1.0 databases without changing existing rows (row counts and checksums of existing tables) | pytest, clean-start | none | M02, extended in M03 and M04 for each new migration |
| R-07 | Create with the broker closed returns 202 `queued` in under 1 s (excluding Redis timeouts) and commits the order and event | pytest | closed AMQP port | M03 (replaces the API part of `test_publish_to_closed_broker_is_bounded`; the 8-second budget assertions move to the relay publisher) |
| R-08 | Broker stopped, orders created, broker started: orders reach a terminal status without operator action. The manual redispatch button still works. | broker, cypress | stop and start RabbitMQ | M03 (replaces Cypress "keeps the order and retries dispatch after the isolated broker returns") |
| R-09 | Relay crash after the confirm and before the completion: republished, stock deducted once | pytest (monkeypatch), lab (`kill -9` hook) | crash hook | M03, M07 |
| R-10 | Relay crash after the claim and before the publish: reclaimed and published | pytest | lease expiry | M03 |
| R-11 | Two relays: every event published at least once, every order terminal, stock exact, `claim lost` counted | lab | second relay replica | M07 |
| R-12 | Redispatch supersedes the live event and inserts the next attempt in one transaction. The old message is skipped. | pytest | none | M03 |
| R-13 | Redispatch racing the relay's completion transaction finishes without deadlock within `lock_timeout` | pytest | two sessions with a controlled interleaving | M03 |
| R-14 | Idempotent replay returns the existing order without a second outbox event. A changed payload returns 409. Concurrent same-key creates give one order and one event. | pytest | concurrent creates | M03 (existing tests extended) |
| R-15 | Legacy recovery handles every category in the [migration plan](migration-and-compatibility.md#legacy-pending-order-recovery-m03). Run twice and concurrently: no duplicate events, no second run changes. Terminal and `FAILED` orders untouched. Items, keys, prices, and events byte-identical. | pytest | seeded legacy rows | M03 |
| R-16 | Uncertain publish and budget expiry reschedule with backoff and republish with the same task id | pytest | slow `_send` stub | M03 |
| R-17 | The UI renders `queued`, `publishing`, `retrying`, `confirmed`, and `failed`. A committed 202 is not ambiguous. Polling is unchanged. Redispatch sends `expected_dispatch_attempt`. | vitest, cypress | none | M03 |
| R-18 | Duplicate delivery deducts stock once | pytest | none | existing, kept |
| R-19 | A stale-attempt message is skipped | pytest | none | existing, kept |
| R-20 | Malformed messages (bad UUID, missing kwargs, unknown schema version, unknown task) reach `orders.dead` once and are registered as `poison_message`. No order changes. | broker, lab | raw Kombu publish | M04 |
| R-21 | Exhausted retries with PostgreSQL up: `FAILED` and `processing_exhausted` in one transaction. The message is never dead-lettered. | pytest | forced `OperationalError` | M04 (extends `test_exhausted_technical_retries_mark_the_order_failed`) |
| R-22 | Exhausted retries with PostgreSQL down: dead-lettered, then registered as `dead_lettered` and marked `FAILED` after PostgreSQL returns | pytest (monkeypatch), lab | stop PostgreSQL during processing | M04, M07 |
| R-23 | A hard time limit requeues and is bounded by the attempt cap. `acks_on_timeout` is false on the task. | pytest (task options), lab (hook) | sleep past the limit | M04, M07 |
| R-24 | A retry publish failure is dead-lettered, not discarded | pytest (monkeypatch), lab | stop the broker between attempts | M04, M07 |
| R-25 | A stale failure never overwrites `CONFIRMED` or `REJECTED` | pytest | none | existing, kept |
| R-26 | The detector registers `stuck_processing` once per order and attempt after the configured threshold, never creates an attempt, and records queue diagnostics, or "unknown" when the broker is unreachable | pytest | backdated `published_at`, threshold override | M04 |
| R-27 | The dead-letter policy applies idempotently to an existing v0.1.0 RabbitMQ volume without `PRECONDITION_FAILED` | broker, lab | old volume | M04 |
| R-28 | Events and failures list, filter, whitelist sorts, and paginate with `page_size` at most 100. Errors use the envelope. | pytest, cypress | none | M05 |
| R-29 | Requeue of a `DEAD` event only for the current attempt of a `PENDING` order. Otherwise 409. `dispatch_attempt` unchanged. | pytest | none | M05 |
| R-30 | Replay creates a new attempt through the outbox with `origin = replay` and a causation link. Terminal orders return 409. A second replay returns 409 `failure_already_replayed`. | pytest | concurrent replays | M05 |
| R-31 | Events UI: lists, filters, diagnostics, confirmation dialogs, skeleton, empty, and error states, keyboard access | vitest, cypress | none | M05 |
| R-32 | `X-Request-ID` flows to the response, the outbox row, the message header, worker logs, and order events | pytest, broker | none | M06 |
| R-33 | `/metrics` matches database state, contains no secrets, and works with Redis down | pytest | Redis down | M06 |
| R-34 | Relay heartbeat staleness (M03) and an unconfigured dead-letter policy (M04) appear in `/health/ready` details without failing readiness | pytest | stale heartbeat, failed policy call | M03, M04 |
| R-35 | Lab scenarios: broker outage during a burst, relay kill loop, worker kill mid-transaction, PostgreSQL restart and pause, Redis down, poison injection, queue purge. The invariant checker passes after each. | lab | Compose stop, kill, pause; Kombu | M07 |
| R-36 | Lab and test targets refuse the demo project name | make | none | M07 |
| R-37 | Upgrade rehearsal: a v0.1.0 volume with every legacy category, upgraded by the documented procedure in a disposable project, recovers with lab invariants 1 to 9 passing (pre-existing items, prices, keys, and events unchanged) | lab | v0.1.0 image, then v0.2.0 | M08 |
| R-38 | Clean start, all gates, and hosted CI green on the release candidate | all | none | M08 |
| R-39 | One event nacked on every attempt does not delay 50 unrelated due events beyond one poll cycle | pytest | publisher stub failing one event id | M03 |
| R-40 | Permanent failures (each class, including a body over `COMMERSE_OUTBOX_MAX_MESSAGE_BYTES`, plus `COMMERSE_OUTBOX_UNCLASSIFIED_LIMIT` consecutive unclassified errors) mark `DEAD` on the detecting claim, with `dispatch_dead`, a `publish_dead` entry (from M04), and dispatch status `failed`, and are never rescheduled. A classified outcome resets the unclassified counter. Transient classes never mark `DEAD`. | pytest | table-driven exceptions | M03, M04 |
| R-41 | Every network and database wait is bounded: connect, statement, and lock timeouts are set (M03), the management API call and the worker statement timeout are set (M04), and a paused PostgreSQL does not hang the relay past its bound (M07) | pytest (settings), lab (pause) | `docker compose pause postgres` | M03, M04, M07 |
| R-42 | Publication retries and legacy recovery never change `orders.dispatch_attempt` (except 0 → 1 for a never-dispatched order) or `processing_attempts` | pytest | repeated failures | M03 |
| R-43 | An order written by a v0.1.0 API after `init` recovery is picked up by the relay's periodic sweep. Anything left is registered as `undispatched_pending`. | pytest (simulated legacy insert), lab | none | M03, M04 |
| R-44 | Retry, replay, and requeue with a stale `expected_dispatch_attempt` return 409. Two concurrent replays create one attempt. | pytest | two sessions | M03 (retry), M05 |
| R-45 | Stats and metrics report publication backlog and processing backlog separately, honor the configured stuck threshold, and match database state | pytest | backdated rows | M04, M06 |
| R-46 | Backoff never exceeds `COMMERSE_OUTBOX_BACKOFF_MAX_SECONDS` for any `n` and any jitter (including the extremes 0.8 and 1.2). Out-of-range D3 settings make the relay refuse to start. | pytest | injected jitter, invalid settings | M02 (backoff), M03 (settings) |
| R-47 | The legacy sweep selects only eligible rows: a v0.2.0 order with an event for its current attempt in any status (including `PUBLISHED` with an unknown outcome) is never selected; a positive attempt without `dispatch_confirmed` is republished, not backfilled; a steady-state v0.2.0 database yields zero selections | pytest | seeded legacy and v0.2.0 rows | M03 |
| R-48 | With a seeded history of at least 100,000 outbox rows and 10,000 registry rows, the claim, sweep, list, stats, and metrics queries use their indexes (`EXPLAIN`), return at most their bound, and finish within `statement_timeout` | pytest | bulk insert | M02 (claim), M03 (sweep), M05 (lists, stats), M06 (metrics) |

### CI coverage (D10)

Hosted CI must keep the critical guarantees on every push. They never become local-only checks.

| Guarantee | Runs in hosted CI as |
| --- | --- |
| Transactional consistency (order and outbox atomic, idempotent create, migrations) | R-01, R-02, R-06, R-14 in `make test` |
| Claims, leases, and fencing | R-03, R-04, R-05, R-10, R-13 in `make test`; R-11 in `make lab-quick` |
| Duplicate-delivery protection and stale attempts | R-09 (pytest), R-12, R-18, R-19, R-25, R-44 in `make test`; R-09 and the invariant checker in `make lab-quick` |
| Automatic publication recovery and retry policy | R-07, R-16, R-39, R-40, R-42, R-46 in `make test`; R-08 in `make e2e`; broker outage in `make lab-quick` |
| Legacy recovery | R-15, R-43, R-47 in `make test` |
| Failure capture and dead letters | R-20 (broker) in `make e2e`; R-21, R-22 to R-24 (pytest parts), R-26 in `make test`; poison injection in `make lab-quick` |
| Bounded queries on large histories | R-48 in `make test` |

Local-only (`make lab`): worker kill loop, PostgreSQL restart and pause, Redis down, queue purge, hard time limit, and the R-22 to R-24 lab parts. Each also has a pytest-level test above. R-37, the upgrade rehearsal, runs in M08 and is recorded in the release verification record.

### Lab invariant checker

Run after each Reliability Lab scenario once the system is quiet. Each check is a SQL query that must return zero rows or `true`:

1. `products.stock_quantity >= 0` for every product.
2. Every `CONFIRMED` order has exactly one `order_confirmed` movement per item, with `quantity_delta = -quantity`.
3. No `order_confirmed` movement belongs to an order that is not `CONFIRMED`.
4. No order has more than one `order_confirmed` or `order_rejected` event.
5. For products the scenario created: final stock equals initial stock plus the sum of their movements.
6. Every `PENDING` order has an outbox event for its current attempt in `PENDING`, `IN_FLIGHT`, or `PUBLISHED`, or an open registry entry.
7. After the quiet period, no `PENDING` order older than the stuck threshold lacks an open registry entry.
8. No outbox event is `IN_FLIGHT` with a lease that expired more than one lease period ago.
9. For orders that existed before the scenario: items, prices, idempotency keys, and earlier events are unchanged.
