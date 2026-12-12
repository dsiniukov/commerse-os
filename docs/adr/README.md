# Architecture decisions

These records capture decisions already accepted in the commerse-os implementation plan. They do not add product scope.

| ADR | Decision |
| --- | --- |
| [0001](0001-modular-monolith.md) | Modular monolith with one worker process |
| [0002](0002-rabbitmq-celery.md) | RabbitMQ and Celery for durable order processing |
| [0003](0003-postgres-row-locking.md) | PostgreSQL row locks for inventory consistency |
| [0004](0004-redis-cache-and-redispatch.md) | Redis cache-aside and manual redispatch |
