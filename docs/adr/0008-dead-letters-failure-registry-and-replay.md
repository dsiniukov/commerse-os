# ADR 0008: Retries, dead letters, failure registry, stuck detection, and guarded replay

- Status: Accepted for v0.2.0 (owner approval of V02-M01, 13 Dec 2026). Not implemented yet: until the milestone that implements it is verified, ADRs 0001–0004 describe the running system. Decisions D5, D6, D13, and D14.
- Date: 2026-12-12

## Context

v0.1.0 can lose a message in four verified ways:

- C1: a failure that cannot be recorded while PostgreSQL is down.
- C2: a retry message that cannot be published.
- C3: a hard time limit.
- C4: a malformed message.

The `orders` queue has no dead-letter exchange, so a rejected message is discarded. Failures exist only in logs. Nothing detects orders that were published but never processed.

## Decision

### Four kinds of "something went wrong"

These four are kept distinct everywhere: in storage, in the API, in the UI, and in metrics.

| Kind | Where it happens | What records it | Order effect | Message |
| --- | --- | --- | --- | --- |
| Business rejection | The worker ran. Stock was short or a product was archived. | `order_rejected` event | `REJECTED` (terminal, a normal outcome) | acknowledged |
| Application-level processing failure | The worker ran, and transient technical errors exhausted retries | `FAILED` plus registry entry (`source = consumer`, `kind = processing_exhausted`) in one transaction | `FAILED` (operator can retry or replay) | acknowledged. It never reaches the dead-letter queue. |
| Broker-level dead letter | A consumer rejected the message without requeue: poison payload, unknown task, a failure that could not be recorded, or a retry that could not be published | Registry entry (`source = dead_letter`, `kind = poison_message` or `dead_lettered`), written by the drain | Poison: none. Valid payload: the guarded `FAILED` transition, applied only if the order is still `PENDING` at that attempt. | routed by RabbitMQ to `orders.dead`, acknowledged there by the drain after recording |
| Publication failure | The relay could not publish, for a permanent reason | Outbox `DEAD`, `dispatch_dead`, registry entry (`source = relay`, `kind = publish_dead`) | Stays `PENDING`. The dispatch projection shows `failed`. | none was ever published |

Two diagnostic findings are not failures of a message: `stuck_processing` and `undispatched_pending` (see the detector below).

### Retries

- Business outcomes are never retried.
- Transient database and lock errors use explicit `self.retry`, at most 3 times, with exponential backoff capped at 30 seconds. This is unchanged.
- Exhausted retries commit the guarded `FAILED` transition and the registry entry in one transaction, then acknowledge.
- If that transaction cannot commit, the task raises `Reject(requeue=False)`, so the message is dead-lettered instead of acknowledged (closes C1).
- A retry message that cannot be published makes Celery raise `Reject(requeue=False)`. The message is now dead-lettered, not discarded (closes C2).
- A hard time limit requeues (`acks_on_timeout=False`). The `processing_attempts` cap bounds it (closes C3).

### Broker dead lettering

- `orders.dlx` is a direct, durable exchange. `orders.dead` is a durable classic queue. The binding uses routing key `orders`.
- The relay applies a RabbitMQ policy, `commerse-orders-dlx` on `^orders$`, idempotently through the management API (5-second timeout, retried with backoff). The policy works on existing v0.1.0 queues without a redeclare. Queue arguments are not used (D6).
- If the policy cannot be applied, the relay keeps publishing, and `/health/ready` reports `dead_letter: unconfigured`. Until the policy is applied, rejected messages are discarded, as in v0.1.0.

### Dead-letter drain

It runs in the relay every 5 seconds. Each run:

1. Takes at most 50 messages with `basic_get`.
2. Builds a bounded, sanitized record: an allowlist of headers, the `x-death` reason and count, and a body excerpt of at most 4 KiB with no credentials.
3. Upserts the registry, unique by `(source, message_id)`, and increments `occurrences` on a repeat.
4. For a valid payload, applies the guarded `FAILED` transition.
5. Commits.
6. Acknowledges.

Lock order: the order first, then the registry row. Commit-then-ack means a crash duplicates the upsert, which is harmless.

### Failure registry: `processing_failures`

- **Identity:** `id`, `source` (`relay`, `consumer`, `dead_letter`, `detector`), `kind` (`publish_dead`, `processing_exhausted`, `poison_message`, `dead_lettered`, `stuck_processing`, `undispatched_pending`).
- **References:** `message_id`, `outbox_event_id`, `order_id`, `dispatch_attempt`.
- **Error details:** `error_code`, `error_detail` (safe, at most 1000 characters), `payload_excerpt` (JSONB, bounded).
- **Tracking:** `correlation_id`, `occurrences`, `first_seen_at`, `last_seen_at`.
- **Resolution:** `status` (`OPEN`, `REPLAYED`, `RESOLVED`, `IGNORED`), `resolution_note`, `resolved_at`.
- Unique keys: `(source, message_id)` where `message_id` is present, and `(kind, order_id, dispatch_attempt)` for detector kinds.
- Indexes: `(status, last_seen_at)`, `(kind, status)`, and `order_id`, so lists and counts stay bounded as the table grows (D13).
- No stack traces or broker URLs are stored. They stay in logs.

### Stuck detection (D5)

The detector runs in the relay every 30 seconds. It never creates a dispatch attempt and never republishes. It keeps two backlogs apart:

- **Publication backlog:** outbox events `PENDING` or `IN_FLIGHT`. The relay owns these and retries them automatically (D3). Measured by count, oldest age, retrying count, and maximum `publish_attempts`.
- **Processing backlog:** `PENDING` orders whose current-attempt event is `PUBLISHED`. Measured by count and oldest age since `published_at`.

Findings:

- **`stuck_processing`:** a processing-backlog order older than `COMMERSE_STUCK_PROCESSING_SECONDS` (default 300, configurable in Compose). Registered once per order and attempt.
- **`undispatched_pending`:** a `PENDING` order with no outbox event for its current attempt and older than 60 seconds. In v0.2.0 this happens only to an order an old v0.1.0 API wrote during an upgrade. Before registering, the detector runs the idempotent legacy sweep ([migration plan](../reliability/migration-and-compatibility.md#legacy-pending-order-recovery-m03)). It registers the order only if the sweep could not handle it.
- **Diagnostics** shown with each finding: the order's events, the outbox event, and the `orders` queue's ready, unacknowledged, and consumer counts from the management API. If the API is unavailable, they show "unknown". The [operator runbook](../reliability/operator-runbook.md) turns these into a decision.

### Guarded replay and operator actions (API in M05)

Every action locks in the global order (orders → processing_failures → outbox_events) and rechecks state after locking.

- **Replay a registry entry.** The request carries `expected_dispatch_attempt`. Replay is allowed only when:
  - the entry is `OPEN`;
  - it names an order that is `PENDING` or `FAILED`;
  - the order's `dispatch_attempt` equals `expected_dispatch_attempt`.

  Replay runs the redispatch transaction ([ADR 0005](0005-transactional-outbox.md)) with `origin = replay` and `causation_id` set to the entry id. It marks the entry `REPLAYED` and inserts `order_replayed`.

  Errors return 409: `order_not_retryable` (terminal), `stale_dispatch_attempt`, or `failure_already_replayed`. Two concurrent replays serialize on the order row. The second sees a changed attempt or a `REPLAYED` entry and gets 409.
- **Requeue a `DEAD` outbox event.** Allowed only when it is the current attempt of a `PENDING` order. It resets the event to `PENDING`, `next_attempt_at = now()`, `unclassified_failures = 0`. It keeps `dispatch_attempt`. Otherwise 409, and the response points to redispatch.
- **Resolve or ignore a registry entry.** Records a note of at most 500 characters. Nothing is replayed.
- **Automatic resolution.** Redispatch and replay resolve `OPEN` entries for older attempts of the same order, with the note "superseded by attempt N". Detector findings are resolved the same way when the order reaches a terminal status.
- The dead-lettered body is never republished. Every replay is a new, audited attempt that passes the normal consumer guard. A message for the replaced attempt that arrives later is skipped as stale.

## Alternatives

- **Celery failure tracking.** Not available without a result backend, which is excluded.
- **Republishing dead letters directly.** Rejected. It skips attempt bookkeeping and can revive stale attempts.
- **Quorum queues with delivery limits.** Deferred (see [ADR 0007](0007-delivery-guarantees-and-consumer-idempotency.md)).
- **Automatic redispatch of stuck orders.** Rejected by D5. A slow but healthy backlog would produce spurious attempts. A lost message is rare and needs a human diagnosis.

## Consequences

- Nothing is silently discarded while RabbitMQ keeps `orders.dead` and PostgreSQL eventually accepts writes.
- Operators get a durable list of failures and findings, diagnostics, and guarded actions.

## Limitations

- A dead letter lost inside RabbitMQ before the drain records it is lost. The order is still found by the detector, because its outbox event is `PUBLISHED` and the order is `PENDING`.
- Poison messages always need a person.
- The registry is kept indefinitely in v0.2.0 (D13). Storage grows without bound.
- No authentication protects the operator endpoints. They share the demo's local-only, same-origin request guard.
