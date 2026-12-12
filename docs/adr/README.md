# Architecture decisions

These records capture decisions already accepted in the commerse-os implementation plan. They do not add product scope.

| ADR | Decision |
| --- | --- |
| [0001](0001-modular-monolith.md) | Modular monolith with one worker process |
| [0002](0002-rabbitmq-celery.md) | RabbitMQ and Celery for durable order processing |
| [0003](0003-postgres-row-locking.md) | PostgreSQL row locks for inventory consistency |
| [0004](0004-redis-cache-and-redispatch.md) | Redis cache-aside and manual redispatch |

## Accepted for v0.2.0 (not implemented yet)

These ADRs come from V02-M01 planning ([v0.2.0 plan](../releases/v0.2.0-plan.md)). The owner accepted them on 13 Dec 2026. ADRs 0001 to 0004 describe the running system until the milestone that implements each accepted ADR is verified. ADR 0005 will then supersede the commit-then-publish parts of ADR 0002 and the manual-only recovery in ADR 0004.

| ADR | Decision | Implemented in |
| --- | --- | --- |
| [0005](0005-transactional-outbox.md) | Transactional outbox for order dispatch | V02-M02, V02-M03 |
| [0006](0006-outbox-relay.md) | Separate outbox relay with `SKIP LOCKED` claims, leases, and fencing | V02-M03 |
| [0007](0007-delivery-guarantees-and-consumer-idempotency.md) | Delivery guarantees, and consumer idempotency without an inbox table | V02-M04 |
| [0008](0008-dead-letters-failure-registry-and-replay.md) | Retries, dead letters, failure registry, and guarded replay | V02-M04, V02-M05 |
| [0009](0009-observability.md) | Correlation ids, structured logs, and database-derived metrics | V02-M06 |
| [0010](0010-reliability-lab.md) | Reliability Lab and fault-injection isolation | V02-M07 |
