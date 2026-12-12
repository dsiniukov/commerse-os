# ADR 0002: RabbitMQ and Celery

- Status: Accepted
- Date: 2026-12-04

## Context

Order acceptance must return before inventory processing finishes. The worker has to survive a process restart, and a repeated message must not deduct stock twice.

## Decision

Publish a durable Celery task to RabbitMQ after the order transaction commits. Use publisher confirms, a bounded producer budget of 8 seconds, late acknowledgements, and persistent messages on a durable queue. The API reports `confirmed`, `failed`, or `uncertain`. Celery has no result backend. PostgreSQL holds order status. The worker runs prefork with concurrency 2.

Business rejection is not retried. Transient database and lock errors retry at most 3 times. `processing_attempts` caps redelivery when a worker dies and Celery's retry counter resets.

## Alternatives

- Celery eager mode or an in-process thread. Rejected as the only proof of delivery. Tests that claim broker integration must use RabbitMQ and a separate worker.
- Kafka. Rejected as out of scope.
- A transactional outbox. Rejected for this POC. The commit-then-publish gap stays explicit.

## Consequences

A crash after commit and before a confirmed publish can leave a `PENDING` order. Uncertain confirms may already be queued. Duplicate delivery is safe because the worker locks the order and stops when it is no longer `PENDING` for that attempt.

The order service and `orders.process_order` task implement this decision. A publisher confirm is recorded as `dispatch_confirmed` and is not treated as worker completion.

## Limitations

This is not exactly-once delivery. Until PostgreSQL accepts the failure or attempt-cap write, a crash loop can redeliver. Manual redispatch is the recovery path. See ADR 0004.
