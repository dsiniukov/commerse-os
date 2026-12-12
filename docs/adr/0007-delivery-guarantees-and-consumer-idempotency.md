# ADR 0007: Delivery guarantees and consumer idempotency without an inbox table

- Status: Accepted for v0.2.0 (owner approval of V02-M01, 13 Dec 2026). Not implemented yet: until the milestone that implements it is verified, ADRs 0001–0004 describe the running system.
- Date: 2026-12-12

## Context

With an outbox and a relay, one dispatch request can be published more than once:

- after an ambiguous publisher confirm;
- after a relay crash between the confirm and the fenced completion;
- by a relay whose lease expired.

RabbitMQ also redelivers unacknowledged messages after a worker loss. v0.2.0 must state its guarantees precisely, bound redelivery, and decide whether an explicit inbox table adds anything.

## Decision

### Guarantees (stated in the README at release)

1. **Atomic intent.** An accepted order always has a committed dispatch request for its current attempt.
2. **At-least-once publication.** While PostgreSQL and RabbitMQ are eventually available and a relay runs, every dispatch request that is not superseded and not permanently failed is published at least once. There is no time bound during outages.
3. **At-least-once delivery.** The queue is durable, messages are persistent, and publishes are confirmed. The worker acknowledges after its database commit (`acks_late`). Worker loss and hard time limits requeue the message.
4. **Effectively-once processing per order.** Stock is deducted at most once per order, and a terminal status is written at most once. The worker locks the order row with `populate_existing` and processes only `PENDING` at the message's `dispatch_attempt`. This is a property of the state transition, not of delivery.
5. **Not guaranteed:** exactly-once delivery, ordering across orders, or a latency bound during outages.

### Ambiguous confirms and duplicates

- An ambiguous publish (confirm timeout, a socket drop after the send, budget expiry) is treated as not published. The relay publishes again.
- If the first copy did arrive, two messages carry the same `dispatch_attempt` and the same task id.
- The first delivery processes the order. Any later delivery sees a terminal status and is skipped. If the two arrive together, the second waits on the order row lock, then sees the terminal status.
- The same holds for a relay crash after the confirm and for a stale relay after lease expiry.

### No inbox table in v0.2.0

The order row, locked and checked for status plus attempt, is this consumer's idempotency record. For this consumer it is stronger than a message-id inbox:

- It rejects duplicates of the same message, as an inbox would.
- It also rejects a different message for an older attempt (a v0.1.0 message, or a superseded event), which an inbox keyed by message id would accept.
- The guard and the business effect commit in the same transaction.

The audit value an inbox would add is provided more cheaply. The worker writes `message_id` (the outbox event id, or the Celery task id for legacy messages) and `correlation_id` into the `order_confirmed`, `order_rejected`, and `order_failed` event details.

Revisit this when a consumer has a side effect that no row-locked state transition guards, such as an external call, an email, or a counter without a natural version. That consumer then gets `consumed_messages(consumer, message_id)`, written in its own transaction.

### Consumer contract (M04)

- Parse and validate inside the task's error handling. An invalid UUID, missing fields, or an unsupported `commerse_schema_version` raises `Reject(requeue=False)`: the message is dead-lettered and nothing is processed.
- The task accepts `**_extensions`, so additive fields do not break older workers.
- `acks_on_timeout=False`: a hard time limit requeues instead of acknowledging.
- The claim transaction (`processing_attempts + 1`) and the outcome transaction stay as in v0.1.0.

### Bounded redelivery

| Message | Deliveries before it stops |
| --- | --- |
| Invalid payload or unknown version | 1. It is rejected to `orders.dead`. |
| Valid payload, business outcome | 1, then 0 or more skipped duplicates |
| Valid payload, transient DB or lock errors | At most 4 executions (1 + 3 Celery retries). Then `FAILED` with a registry entry, or, if that cannot be written, a rejection to `orders.dead`. |
| Valid payload, worker loss or hard time limit after the claim committed | At most 4 per `dispatch_attempt`, through the `processing_attempts` cap. Then `FAILED` at the next delivery. |
| Valid payload, PostgreSQL unreachable for the whole time | The claim fails, so retries proceed as transient. After the retries, the unrecordable failure is rejected to `orders.dead` and recorded when PostgreSQL returns (FM-12). Every database wait is bounded by `connect_timeout`, `lock_timeout`, and `statement_timeout` before the 20-second soft limit. |
| A message that kills the worker process before its claim commits | Not bounded on a classic queue. See Limitations. |

## Alternatives

- **An inbox table for every consumer.** Rejected for v0.2.0. One extra write per message plus retention, and no guarantee beyond the attempt guard for this consumer.
- **Broker deduplication** (a plugin, or stream deduplication). Rejected. It needs a plugin or a different queue type, and it only covers a time window.
- **Celery task ids for deduplication.** Rejected. There is no result backend, by design.
- **Quorum queues with `delivery-limit`.** Deferred. It would bound the crash-before-claim case, but it needs a new queue type, a new queue name, and a migration of in-flight messages.

## Consequences

- Duplicates appear as `duplicate or stale task skipped` log lines, and from M06 as a metric. They are expected.
- The v0.1.0 duplicate-delivery, stale-attempt, and stale-failure tests stay unchanged (R-18, R-19, R-25). M04 adds message-id audit assertions.

## Limitations

- The guarantee depends on every consumer side effect living inside the order transaction.
- A message lost inside RabbitMQ after a confirm is detected (the stuck detector, [ADR 0008](0008-dead-letters-failure-registry-and-replay.md)), not redelivered automatically (D5).
- **Uncertainty U-3:** a message that crashes the worker process before its claim commits is redelivered without a bound on a classic queue. Validation is pure Python before any database access, which makes this unlikely, but it is not excluded.
