# ADR 0003: PostgreSQL inventory consistency

- Status: Accepted
- Date: 2026-12-04

## Context

Two orders, or an order and a manual adjustment, can target the same product. Partial fulfillment and negative stock are not acceptable. SQLite cannot represent the locking behavior the demo needs to prove.

## Decision

PostgreSQL is the source of truth at `READ COMMITTED`. The worker locks the order row with `SELECT … FOR UPDATE`, then locks product rows in primary-key order. It deducts every line and writes movements, or it rejects the order and leaves stock unchanged. `stock_quantity >= 0` is also a database constraint. Money is `NUMERIC` and Python `Decimal`, quantized to `0.01` with `ROUND_HALF_UP`.

A technical failure is rolled back. A second transaction marks the order `FAILED` only when it is still `PENDING` and the `dispatch_attempt` still matches. `CONFIRMED` and `REJECTED` are never overwritten.

Idempotency uses a unique key and a request fingerprint. The same payload returns the existing order. A different payload returns HTTP 409.

## Alternatives

- Serializable isolation for every request. Rejected as extra retry complexity when row locks already define the critical section.
- Deducting stock in the API request. Rejected because processing is asynchronous and must stay atomic in the worker.
- Optimistic version columns without row locks. Rejected because the plan specifies row locks and a consistent lock order.

## Consequences

Concurrency tests need separate PostgreSQL sessions. Lock order plus a 5-second `lock_timeout` limits deadlock waits. Historical seed data is inserted in its final state so a restart does not deduct stock again.

## Limitations

Application code can still ship a bug that skips a lock. The check constraint is the last guard against negative stock, not a substitute for the transaction.
