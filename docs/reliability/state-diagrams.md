# Event and dispatch state diagrams

Status: planned for v0.2.0 (V02-M01). Diagrams marked **v0.1.0** describe the code at `61ff46f`. Diagrams marked **planned** describe the target. [docs/architecture.md](../architecture.md) adopts them only after the milestone that implements them is verified.

Decisions behind these diagrams:

- [ADR 0005](../adr/0005-transactional-outbox.md): outbox
- [ADR 0006](../adr/0006-outbox-relay.md): relay and retry policy
- [ADR 0007](../adr/0007-delivery-guarantees-and-consumer-idempotency.md): consumer
- [ADR 0008](../adr/0008-dead-letters-failure-registry-and-replay.md): failures, detection, and replay

## Order status (v0.1.0, unchanged in v0.2.0)

v0.2.0 changes how a dispatch attempt reaches the worker, not what the worker may do with it.

```mermaid
stateDiagram-v2
  [*] --> PENDING: create (attempt 1 in v0.2.0)
  PENDING --> CONFIRMED: worker, stock available, current attempt
  PENDING --> REJECTED: worker, stock short or product archived
  PENDING --> FAILED: retries exhausted, attempt cap, or a dead-lettered valid message
  FAILED --> PENDING: redispatch or replay (new attempt)
  PENDING --> PENDING: redispatch or replay (new attempt)
  CONFIRMED --> [*]
  REJECTED --> [*]
```

Guards that stay in force:

- Only `PENDING` with `dispatch_attempt` equal to the message's attempt is processed.
- `CONFIRMED` and `REJECTED` are terminal. Redispatch, replay, and stale failures return 409 or do nothing.
- Every transition runs under a row lock on the order with `populate_existing`.
- The `FAILED` transition, wherever it is triggered (worker, drain, attempt cap), applies only when the order is still `PENDING` at that attempt.

## Outbox event lifecycle (planned, M02 to M05)

One row in `outbox_events` per dispatch attempt (`order.dispatch_requested`). A partial unique index allows at most one live (`PENDING` or `IN_FLIGHT`) row per order.

```mermaid
stateDiagram-v2
  [*] --> PENDING: create, redispatch, replay, legacy_recovery
  [*] --> PUBLISHED: legacy_backfill (v0.1.0 confirm, not republished)
  PENDING --> IN_FLIGHT: claim (SKIP LOCKED, new token, lease, publish_attempts + 1)
  IN_FLIGHT --> IN_FLIGHT: lease expired, reclaimed with a new token
  IN_FLIGHT --> PUBLISHED: broker confirm, fenced completion
  IN_FLIGHT --> PENDING: transient failure or uncertain outcome, backoff, fenced
  IN_FLIGHT --> PENDING: graceful shutdown releases the claim
  IN_FLIGHT --> DEAD: permanent failure, or 5 consecutive unclassified errors
  PENDING --> SUPERSEDED: redispatch or replay for a newer attempt
  IN_FLIGHT --> SUPERSEDED: newer attempt or terminal order (the stale relay's fenced update then matches no row)
  DEAD --> PENDING: guarded requeue (current attempt of a PENDING order only)
  DEAD --> SUPERSEDED: redispatch or replay for a newer attempt
  PUBLISHED --> [*]
  SUPERSEDED --> [*]
```

Notes:

- `publish_attempts` increments at each claim, including a reclaim. Backoff is capped at 60 seconds after jitter (ADR 0006, configuration). **No transition here changes `orders.dispatch_attempt`.**
- Transient failures never lead to `DEAD` (D3). Only the permanent and unclassified rules in [ADR 0006](../adr/0006-outbox-relay.md#failure-classification-d3) do.
- `PUBLISHED` means the broker confirmed the message. It does not mean the worker processed it.
- Rows are not deleted in v0.2.0 (D13).

## Publication backlog and processing backlog (planned, M04 and M06)

```mermaid
flowchart LR
  subgraph pub[Publication backlog: relay retries automatically]
    q1[outbox PENDING or IN_FLIGHT]
  end
  subgraph proc[Processing backlog: waiting for the worker]
    q2[outbox PUBLISHED and order PENDING]
  end
  q1 -->|confirm| q2
  q2 -->|worker commits| done[order CONFIRMED, REJECTED, or FAILED]
  q2 -->|older than COMMERSE_STUCK_PROCESSING_SECONDS| stuck[stuck_processing finding, no automatic attempt]
  stuck -->|operator runbook, guarded replay| q1
```

## Dispatch projection (planned, M03)

The `dispatch` object in order responses keeps its shape: `{status, attempt, detail}`. It is derived from the outbox event for the current attempt. Orders without one keep the v0.1.0 projection.

| Outbox event for the current attempt | `dispatch.status` | UI label (proposed) | Redispatch offered |
| --- | --- | --- | --- |
| `PENDING`, `publish_attempts = 0` | `queued` (new) | Queued | yes, while the order is `PENDING` or `FAILED` |
| `IN_FLIGHT` | `publishing` (new) | Publishing | yes |
| `PENDING`, `publish_attempts > 0` | `retrying` (new) | Retrying publication | yes |
| `PUBLISHED` (including `legacy_backfill`) | `confirmed` | Broker accepted | yes, while the order is `PENDING` or `FAILED` |
| `DEAD` | `failed` | Dispatch failed | yes |
| none (legacy, before recovery) | v0.1.0 rules (`confirmed`, `failed`, `uncertain`, `not_dispatched`) | unchanged | unchanged |

`detail` carries a safe message: the last error code in plain words and, for `retrying`, the next attempt time. It never contains broker internals or a stack trace.

## Create and dispatch sequence (planned, M03)

```mermaid
sequenceDiagram
  participant UI as Client
  participant API as FastAPI
  participant DB as PostgreSQL
  participant R as OutboxRelay
  participant MQ as RabbitMQ
  participant W as CeleryWorker

  UI->>API: POST /api/v1/orders (idempotency key)
  API->>DB: BEGIN
  API->>DB: INSERT order (PENDING, attempt 1), items, order_created
  API->>DB: INSERT outbox event (PENDING, origin create), dispatch_requested
  API->>DB: COMMIT
  API-->>UI: 202, dispatch queued
  loop poll interval
    R->>DB: claim due events (SKIP LOCKED), token, lease, COMMIT
    R->>MQ: publish (task_id = event id), wait for confirm, at most 8 s
    alt confirmed
      R->>DB: INSERT dispatch_confirmed, fenced UPDATE PUBLISHED, COMMIT
    else transient or uncertain
      R->>DB: fenced UPDATE PENDING with backoff and safe error, COMMIT
    else permanent
      R->>DB: INSERT dispatch_dead and registry entry, fenced UPDATE DEAD, COMMIT
    end
  end
  MQ->>W: deliver (at least once)
  W->>DB: lock order, check PENDING and attempt, lock products by id
  W->>DB: deduct stock and CONFIRMED, or REJECTED, COMMIT
  W->>MQ: ack
  UI->>API: poll GET /api/v1/orders/{id} (1 s, 3 s, stop at 60 s)
```

No database transaction is open while the relay waits for the broker. A crash between the confirm and the fenced completion leads to a reclaim and a duplicate publish, which the worker skips.

## Lock order (planned, M03 to M05)

Every writer takes row locks in this order: **orders → processing_failures → outbox_events → products**.

| Writer | Locks, in order |
| --- | --- |
| Create | Inserts only. The FK checks on products take `FOR KEY SHARE` in product id order, as in v0.1.0. |
| Redispatch and replay | order `FOR NO KEY UPDATE` → registry entries of older attempts `FOR UPDATE` (resolved; for replay, the replayed entry too) → outbox rows of that order |
| Relay completion and staleness check | `INSERT order_events`, whose FK takes `FOR KEY SHARE` on the order → registry upsert (DEAD only) → fenced outbox `UPDATE` |
| Drain | order `FOR UPDATE` (valid payload) → registry upsert |
| Detector and legacy sweep | order `FOR NO KEY UPDATE` → registry or outbox insert |
| Worker | order `FOR UPDATE` → registry insert (exhausted only) → products in id order |

`FOR NO KEY UPDATE` does not conflict with `FOR KEY SHARE`, so redispatch never deadlocks with a relay completion. Test R-13 proves it. Every transaction outside the worker's processing sets `lock_timeout = 5s`.

## Consumer message path (planned, M04)

```mermaid
stateDiagram-v2
  [*] --> Delivered
  Delivered --> RejectedToDLX: invalid payload, unknown schema version, unknown task
  Delivered --> Skipped: order terminal or attempt stale (ack)
  Delivered --> Processed: CONFIRMED or REJECTED committed (ack)
  Delivered --> RetryScheduled: transient DB or lock error, retries left (new message, ack)
  RetryScheduled --> Delivered
  RetryScheduled --> RejectedToDLX: retry publish failed (Celery Reject)
  Delivered --> FailedRecorded: retries exhausted, FAILED and processing_exhausted in one transaction (ack)
  Delivered --> RejectedToDLX: retries exhausted, failure cannot be recorded
  Delivered --> Requeued: worker lost or hard time limit (bounded by processing_attempts)
  Requeued --> Delivered
  RejectedToDLX --> Registered: drain records poison_message or dead_lettered, guarded FAILED for a valid payload, then acks
  Skipped --> [*]
  Processed --> [*]
  FailedRecorded --> [*]
  Registered --> [*]
```

## Failure registry lifecycle (planned, M04 and M05)

Kinds: `publish_dead` (relay), `processing_exhausted` (consumer), `poison_message` and `dead_lettered` (dead-letter drain), and `stuck_processing` and `undispatched_pending` (detector).

```mermaid
stateDiagram-v2
  [*] --> OPEN: recorded
  OPEN --> OPEN: seen again (occurrences + 1, last_seen_at)
  OPEN --> REPLAYED: guarded replay created a new attempt (causation link)
  OPEN --> RESOLVED: operator resolves, a newer attempt supersedes it, or the order became terminal
  OPEN --> IGNORED: operator ignores (for example, a poison test message)
  REPLAYED --> [*]
  RESOLVED --> [*]
  IGNORED --> [*]
```

Replay requires an `OPEN` entry, an order in `PENDING` or `FAILED`, and a matching `expected_dispatch_attempt`. It runs the redispatch transaction. It never republishes the dead-lettered body. Poison entries without an order can only be resolved or ignored.

## RabbitMQ topology (planned, M04)

```mermaid
flowchart LR
  relay[Outbox relay] -->|publish with confirms| ex[default exchange]
  ex --> q[orders queue, durable]
  q --> worker[Celery worker]
  q -->|reject without requeue, policy commerse-orders-dlx| dlx[orders.dlx exchange]
  dlx --> dq[orders.dead queue, durable]
  dq --> drain[Dead-letter drain in the relay process]
  drain --> pg[(processing_failures in PostgreSQL)]
```

The dead-letter settings come from a RabbitMQ policy, not from queue arguments, so an existing durable `orders` queue on a v0.1.0 volume needs no redeclare. See [migration and compatibility](migration-and-compatibility.md#rabbitmq-topology-change-m04).
