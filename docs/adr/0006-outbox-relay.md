# ADR 0006: Outbox relay process, claims, leases, fencing, and retry policy

- Status: Accepted for v0.2.0 (owner approval of V02-M01, 13 Dec 2026). Not implemented yet: until the milestone that implements it is verified, ADRs 0001–0004 describe the running system. Decisions D3 (with the confirmed values below) and D9.
- Date: 2026-12-12

## Context

[ADR 0005](0005-transactional-outbox.md) puts dispatch requests in `outbox_events`. Something must publish them to RabbitMQ with publisher confirms. It must:

- survive crashes;
- never hold a database transaction across the publish;
- tolerate more than one instance;
- bound every network wait;
- keep retrying genuinely transient failures, and stop on permanent ones;
- keep a failing event from starving the others.

## Decision

### Process

The relay is a separate, long-running process: `python -m app.modules.outbox.relay`. It is a new Docker Compose service, `outbox-relay`, built from the **existing backend image**, with one replica by default. It adds no infrastructure technology, image, or dependency.

The relay process runs four loops, each with its own interval and error isolation:

1. publish: every 500 ms with jitter when idle (D9)
2. dead-letter drain: every 5 seconds ([ADR 0008](0008-dead-letters-failure-registry-and-replay.md))
3. detector and legacy sweep: every 30 seconds ([ADR 0008](0008-dead-letters-failure-registry-and-replay.md), [migration plan](../reliability/migration-and-compatibility.md))
4. heartbeat: every 5 seconds

### Publish loop

1. **Claim**, in one short transaction:
   - Select up to 20 due events: `status = 'PENDING' AND next_attempt_at <= now()`, or `status = 'IN_FLIGHT' AND lease_expires_at < now()`.
   - Order by `next_attempt_at, created_at`.
   - Lock with `FOR UPDATE OF outbox_events SKIP LOCKED`.
   - Set `IN_FLIGHT`, a fresh `claim_token`, `claimed_by`, `lease_expires_at = now() + 30 s`, `publish_attempts + 1`, and `next_attempt_at = now() + backoff(publish_attempts)`.
   - Commit.

   An expired lease is reclaimed like a due event. Its earlier claim token stops matching.
2. **Staleness check**, per event: if the order is terminal or its current attempt is newer, insert `dispatch_superseded` and make a fenced update to `SUPERSEDED`, in the record lock order of step 4. Nothing is published.
3. **Publish**, outside any transaction: `orders.process_order` with `task_id = event id`, kwargs unchanged, and envelope headers.
4. **Record**, in a short transaction fenced by `WHERE id = :id AND claim_token = :token AND status = 'IN_FLIGHT'`. Lock order: the order event first (its foreign key takes `FOR KEY SHARE` on the order), then the outbox row.
   - **Confirmed:** insert `dispatch_confirmed`, then set `PUBLISHED`, `published_at`, and `last_publish_outcome`.
   - **Transient:** return the event to `PENDING` with its backoff, outcome, and a safe error.
   - **Permanent:** set `DEAD`, insert `dispatch_dead` and a `publish_dead` registry entry.
   - **The fenced update matches no row:** the claim was lost (lease expired, superseded, reclaimed). Roll back, log `claim lost`, and count it. The publish may already have happened. That is safe and is the duplicate case in [ADR 0007](0007-delivery-guarantees-and-consumer-idempotency.md).
5. **Graceful shutdown** (SIGTERM): finish the current publish, release unpublished claims to `PENDING`, and exit within the 30-second grace period.

Publication retries never change `orders.dispatch_attempt` or `orders.processing_attempts`.

### Failure classification (D3)

| Class | Examples | Handling | Terminal? |
| --- | --- | --- | --- |
| Transient, connection-level | connection refused; DNS failure (`EAI_AGAIN`, `EAI_NONAME`); connect timeout; reset or closed connection; AMQP connection error; confirm timeout; publish budget expiry | Back off, stop the batch, release the remaining claims with a short backoff, reconnect | Never. Retries are unlimited while the cause is classified transient. |
| Transient, event-level | broker `basic.nack` for this message | Back off this event and continue the batch | Never |
| Permanent | the envelope cannot be built (missing or invalid `order_id` or attempt); unknown `event_type` or `schema_version`; the order row does not exist; the serialized body exceeds `COMMERSE_OUTBOX_MAX_MESSAGE_BYTES` (128 KiB) | `DEAD` at once, with `dispatch_dead` and a `publish_dead` registry entry. Never rescheduled. | Yes. Visible in metrics, logs, the Events UI, and the order's dispatch status (`failed`). |
| Unclassified | any other exception | Treated as transient, logged at `ERROR`, `unclassified_failures + 1` (reset by any classified outcome) | After `COMMERSE_OUTBOX_UNCLASSIFIED_LIMIT` (5) consecutive unclassified failures on the same event: `DEAD` with error code `unclassified` |

Classification is a pure function with a table-driven test (like `test_publishing.py` today) over Kombu and py-amqp exception chains, including `__cause__`.

### Backoff and fairness

- Backoff for claim `n` (`publish_attempts`) is `delay = min(cap, base × j)`, where `base = min(2^(n-1), cap)`, `j` is uniform in [0.8, 1.2], and `cap = COMMERSE_OUTBOX_BACKOFF_MAX_SECONDS` (60). The cap applies **after** jitter, so the actual delay never exceeds 60 seconds.
- Due events are claimed in `next_attempt_at` order. A failing event's `next_attempt_at` moves forward on every claim, so it falls behind fresher events.
- Event-level failures do not stop the batch.
- Connection-level failures stop the batch, but those affect every event equally, so no event is singled out.
- Test R-39 proves that one event failing on every attempt does not delay unrelated events beyond one poll cycle.

### Configuration (D3, confirmed values)

The relay reads these settings at startup through `app.core.config` and refuses to start (exit non-zero, `ERROR` log) if a value is out of range. Compose sets the defaults explicitly.

| Setting | Default | Allowed | Semantics |
| --- | --- | --- | --- |
| `COMMERSE_OUTBOX_BACKOFF_MAX_SECONDS` | 60 | 1 to 60 | Upper bound on the actual delay between publication attempts of one event, after jitter. |
| `COMMERSE_OUTBOX_UNCLASSIFIED_LIMIT` | 5 | 1 to 100 | Consecutive unclassified failures of one event before it becomes `DEAD` (`error_code = unclassified`). Any classified outcome (confirm, transient, nack) resets the counter to 0. |
| `COMMERSE_OUTBOX_MAX_MESSAGE_BYTES` | 131072 (128 KiB) | 1024 to 131072 | Maximum size of the serialized AMQP message body (the encoded Celery kwargs). Measured before publishing. A larger body is a permanent failure (`message_too_large`). |

Rules that no setting can change:

- **Transient failures** are retried without a count limit, at most `COMMERSE_OUTBOX_BACKOFF_MAX_SECONDS` apart.
- **Permanent failures**, including `message_too_large`, go to `DEAD` on the claim that detects them. They are never rescheduled, so there is no retry loop. They leave `DEAD` only through an operator's guarded requeue or a redispatch. A requeued event that is still permanently broken returns to `DEAD` after one claim.
- **No publication retry changes `orders.dispatch_attempt` or `processing_attempts`.** Only `publish_attempts`, `unclassified_failures`, `next_attempt_at`, and the outcome fields of the outbox row change.
- Lease (30 s), batch size (20), and poll interval (500 ms) are constants in v0.2.0.

### Bounded network and database waits

| Operation | Bound |
| --- | --- |
| AMQP connect | 2 s (`broker_connection_timeout`) |
| AMQP heartbeat on the relay connection | 30 s, so half-open sockets are detected |
| Publisher confirm | 3 s per publish (`confirm_timeout`) |
| Producer retries | at most 2, with an interval of 0.5 s or less |
| Whole publish (wall clock) | 8 s. A thread still alive after a second budget makes the relay release its claims and exit non-zero, and Compose restarts it. |
| Management HTTP API (policy, queue depth) | 5 s |
| PostgreSQL connect | 5 s (`connect_timeout`, added for every process in M03) |
| PostgreSQL row lock wait | 5 s (`SET LOCAL lock_timeout`) |
| PostgreSQL statement (relay, drain, detector, and metrics transactions) | 10 s (`SET LOCAL statement_timeout`) |
| PostgreSQL statement (worker processing transaction, added in M04) | 10 s, below the 20-second soft limit |
| Dead-letter `basic_get` | 5 s socket timeout |
| Shutdown | 30 s grace period |

### Visibility of prolonged failures

- **Logs:**
  - Every failed attempt logs `publication retry scheduled` at `WARNING`, with `event_id`, `order_id`, `dispatch_attempt`, `publish_attempt`, `error_code`, and `retry_in_s`.
  - When an event's `publish_attempts` reaches 5, 10, 20, 40, and so on, the relay also logs `publication delayed` at `ERROR`.
  - Permanent failures log `publication dead` at `ERROR`.
- **Metrics** ([ADR 0009](0009-observability.md)): the publication backlog by state, the oldest pending age, the retrying count, the maximum `publish_attempts`, and the dead count.
- **UI:** the order's dispatch `retrying` status with the last safe error and the next attempt time (M03), and the Events page filter for retrying and dead events (M05).

### Locks

The global lock order is orders → processing_failures → outbox_events → products.

- Redispatch and replay lock the order `FOR NO KEY UPDATE`, which does not conflict with the `FOR KEY SHARE` that the relay's order-event insert takes.
- Every relay transaction sets `lock_timeout` and `statement_timeout`.

### Sessions

The relay creates its own engine with `pool_pre_ping=True` and `connect_timeout`. It uses one session per transaction and never shares a session with the publish thread, which receives plain values only.

## Alternatives

- **Celery beat periodic task.** Rejected. It publishes through the broker whose outage it must survive, runs as a singleton, and missed ticks are not replayed.
- **A thread inside the API process.** Rejected. It is coupled to uvicorn's lifecycle, and it multiplies with API replicas.
- **Advisory-lock leader election.** Rejected. `SKIP LOCKED` with fencing makes several relays safe, as R-03, R-04, and R-11 prove, without a failover delay.
- **Holding the row lock during the publish (no lease).** Rejected. It holds a transaction across the broker call, which the invariants forbid.
- **Bounded transient retries, then `DEAD`.** Rejected by D3. A long broker outage would kill healthy events. Visibility comes from metrics and logs instead.

## Consequences

- One new Compose service (`outbox-relay`) from the existing image and one health check. No new infrastructure technology.
- Publication normally follows the commit within the poll interval plus the publish time, under about 1 second. This is a target, not a measured guarantee.
- A relay crash delays affected events by at most the lease (30 s) plus a poll interval.
- A relay that outlives its lease can publish an event another relay also publishes. The consumer guard absorbs the duplicate.

## Limitations

- No ordering guarantee across orders.
- Sequential publishing per relay is sized for a demo, not for high throughput.
- With no relay running, nothing is published. The heartbeat detail in `/health/ready` and the backlog metrics show it.
