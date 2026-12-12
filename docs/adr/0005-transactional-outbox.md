# ADR 0005: Transactional outbox for order dispatch

- Status: Accepted for v0.2.0 (owner approval of V02-M01, 13 Dec 2026). Not implemented yet: until the milestone that implements it is verified, ADRs 0001–0004 describe the running system. Decisions D1, D4, and D13. When it is implemented and verified in V02-M03, it supersedes the commit-then-publish parts of ADR 0002 and the manual-only recovery in ADR 0004.
- Date: 2026-12-12

## Context

v0.1.0 commits the order, commits a dispatch attempt, then publishes inside the HTTP request. An API crash, a database error between those commits, or a broker outage leaves a `PENDING` order with no message. Only a manual retry recovers it (failure windows P1 to P4 in [failure modes](../reliability/failure-modes.md)). The request also waits up to 8 seconds for the broker.

## Decision

Write the dispatch request to a PostgreSQL table, `outbox_events`, in the same transaction as the state change that needs it. A separate relay publishes it later ([ADR 0006](0006-outbox-relay.md)).

### Atomic create (D1)

The order (`PENDING`, `dispatch_attempt = 1`), its items, `order_created`, `dispatch_requested`, and one `order.dispatch_requested` outbox event commit in one transaction. The API does not contact RabbitMQ. A new order returns 202 with dispatch `queued`.

### Request idempotency is preserved exactly

- The same key with the same payload returns the existing order with 200. The same key with a different payload returns 409 `idempotency_conflict`.
- Concurrent creates with one key still race on `uq_orders_idempotency_key`. The loser rolls back its whole transaction, outbox event included, then reloads the winner. One order and one outbox event exist.
- Fingerprints, price snapshots, total computation, validation, and error codes do not change.
- Intentional contract changes are listed in the [migration plan](../reliability/migration-and-compatibility.md#api-compatibility).

### Atomic redispatch

`POST /orders/{id}/retry` runs one transaction:

1. Lock the order (`FOR NO KEY UPDATE`).
2. Set `OPEN` registry entries for older attempts of the order to `RESOLVED`, with the note "superseded by attempt N". Registry rows are locked before outbox rows (global lock order: orders → processing_failures → outbox_events → products).
3. Mark the order's earlier events that are `PENDING`, `IN_FLIGHT`, or `DEAD` as `SUPERSEDED`. The `order_redispatched` (or `order_replayed`) event lists the superseded event ids.
4. Advance `dispatch_attempt`.
5. Insert the new event and `order_redispatched`.

An optional body `{"expected_dispatch_attempt": n}` returns 409 `stale_dispatch_attempt` when the order has moved on. The UI always sends it. Clients that send no body keep the v0.1.0 behavior.

### Two attempt counters, never conflated

- `orders.dispatch_attempt` is the business-level dispatch attempt. Only create, redispatch, replay, and legacy recovery of a never-dispatched order (0 → 1) change it.
- `outbox_events.publish_attempts` counts relay claims of one event. Publication retries never change `dispatch_attempt` or `processing_attempts`.

### Event identity

- `outbox_events.id` (UUID) is the event id, the Celery task id, and the AMQP message id.
- `UNIQUE (order_id, event_type, dispatch_attempt)` gives one logical dispatch request per attempt.
- A partial unique index allows at most one `PENDING` or `IN_FLIGHT` event per order.
- Supporting indexes: a partial index on `next_attempt_at` for `PENDING` rows, a partial index on `lease_expires_at` for `IN_FLIGHT` rows, `order_id`, and `(status, created_at)`.

### Envelope and versioning

- Logical envelope fields: `event_id`, `event_type`, `schema_version` (1), `occurred_at`, `aggregate` (`order`, id), `correlation_id`, `causation_id`, and `payload` (`order_id`, `dispatch_attempt`).
- On the wire, `payload` stays the Celery kwargs of `orders.process_order`, unchanged from v0.1.0. The other fields travel in message headers.
- Additive fields keep the version. A breaking change bumps `schema_version`. The consumer rejects unknown versions to the dead-letter queue.

### Columns

| Column | Meaning |
| --- | --- |
| `status` | `PENDING`, `IN_FLIGHT`, `PUBLISHED`, `DEAD`, or `SUPERSEDED` |
| `origin` | `create`, `redispatch`, `replay`, `legacy_recovery`, or `legacy_backfill` |
| `publish_attempts` | Relay claims of this event |
| `unclassified_failures` | Consecutive failures with an unrecognized error (ADR 0006) |
| `next_attempt_at` | When the event is next due |
| `claim_token`, `claimed_by`, `lease_expires_at` | The relay's current claim |
| `last_publish_outcome` | `confirmed`, `failed`, or `uncertain` |
| `last_error_code`, `last_error` | Safe text, at most 500 characters |
| `correlation_id`, `causation_id` | Tracing ids |
| `created_at`, `updated_at`, `published_at` | Timestamps |

Check constraints tie `IN_FLIGHT` to a token and a lease, and `PUBLISHED` to `published_at`.

### Projection

`dispatch.status` is derived from the current attempt's event: `queued`, `publishing`, `retrying`, `confirmed`, or `failed` ([state diagrams](../reliability/state-diagrams.md#dispatch-projection-planned-m03)). An order without an outbox event keeps the v0.1.0 projection. No column is added to `orders`.

### Legacy recovery (D4)

An idempotent service function gives stranded v0.1.0 `PENDING` orders an outbox event. It never creates a new attempt except for an order that was never dispatched (attempt 0 → 1) ([migration plan](../reliability/migration-and-compatibility.md#legacy-pending-order-recovery-m03)).

## Alternatives

- **Commit-then-publish with an automatic redispatch sweeper.** Rejected. It still loses the order-to-message link at commit, and it has to guess about uncertain publishes.
- **Outbox plus an in-request fast-path publish.** Not chosen (D1). It gives lower latency, but adds two publishers per event and an 8-second request during outages.
- **Change data capture (Debezium, logical replication).** Rejected. It needs new infrastructure.
- **`LISTEN/NOTIFY` as the transport.** Rejected, because notifications are lost without a listener. It may later be a wake-up hint (D9).
- **Outbox rows in `order_events`.** Rejected. It would mix immutable audit history with a mutable work queue.

## Consequences

- An accepted order always has a durable dispatch request. Create latency no longer depends on RabbitMQ.
- "Broker accepted" appears asynchronously in the order's dispatch projection, normally within about 1 second.
- Publication is at-least-once. Duplicates are absorbed by the consumer guard ([ADR 0007](0007-delivery-guarantees-and-consumer-idempotency.md)).
- The AGENTS.md invariants about an in-request 8-second publish and `confirmed`/`failed`/`uncertain` create responses are replaced for new orders once V02-M03 is verified. The 8-second budget remains a per-publish bound inside the relay.

## Limitations

- The outbox is only as durable as the single PostgreSQL volume.
- Rows are kept indefinitely in v0.2.0 (D13). Storage grows without bound; every query is index-backed and bounded, so nothing loads the full history ([migration plan, data retention](../reliability/migration-and-compatibility.md#data-retention)).
- This is not exactly-once delivery.
