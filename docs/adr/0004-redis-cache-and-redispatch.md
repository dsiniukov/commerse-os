# ADR 0004: Redis cache and manual redispatch

- Status: Accepted
- Date: 2026-12-04

## Context

The dashboard reads aggregates that do not need to be current to the millisecond. RabbitMQ publication can fail or time out after the order is already committed. The POC does not include a transactional outbox.

## Decision

Cache one dashboard summary key in Redis for 30 seconds. Mutations delete that key after commit. Cache reads and deletes are best-effort: log the error and continue. Product and order routes do not depend on Redis. `/health/ready` depends on PostgreSQL and only reports Redis and RabbitMQ as details.

When publication fails or is uncertain, keep the `PENDING` order, store a dispatch event, and return the order id with that dispatch status. `POST /orders/{id}/retry` republishes a `PENDING` order, or resets a `FAILED` order to `PENDING` under a row lock, then publishes a new attempt. It rejects `CONFIRMED` and `REJECTED` orders.

## Alternatives

- Redis as the order store or Celery result backend. Rejected. Order status stays in PostgreSQL.
- Failing the API when Redis is down. Rejected. The cache is degradable.
- An outbox table drained by a publisher. Rejected for this version. Redispatch is the explicit recovery mechanism.

## Consequences

Operators can recover a pending order after the broker returns. The UI can show the dispatch situation after a reload because the event is persisted. Dashboard numbers can be up to 30 seconds stale, and a missed invalidation still expires.

## Limitations

Redispatch is manual. A message that was actually queued during an uncertain publish can be delivered along with the redispatch. Processing stays idempotent (ADR 0002 and ADR 0003). This is not automatic crash-safe publication.
