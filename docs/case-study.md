# commerse-os case study

commerse-os is a local portfolio project. It has not served customers or a production workload.

## Problem

An order that contains several products must take all of the stock or none of it. The same logical order can be submitted twice, and the queue can deliver the same task twice. The stock figure still has to match the movements that were committed.

## Scope

One React back office, one FastAPI codebase, a separate Celery worker, PostgreSQL, RabbitMQ, and Redis. Authentication, payments, and a transactional outbox were left out on purpose so the inventory and messaging behavior stayed small enough to test.

## Architecture

Nginx is the only process the browser calls. FastAPI commits an order as `PENDING`, then publishes the `orders.process_order` task to the durable `orders` queue. The worker locks the order and the products and writes one terminal outcome. Redis holds a dashboard summary for 30 seconds. PostgreSQL remains authoritative when Redis is down.

## Concurrency

Product rows are locked in primary-key order inside the same transaction as the order. The stock check and the deductions commit together. A competing order sees the updated quantity or waits. A check constraint rejects a negative quantity if a lock is missed.

## At-least-once delivery

Publisher confirms mean the broker accepted a message. They do not mean a worker finished. Retries, restarts, and an explicit redispatch can deliver the same order again. The worker continues only while the order is still `PENDING` for that `dispatch_attempt`. A terminal order is left unchanged, and no second deduction movement is written.

## The stale identity-map bug

`claim_attempt` locks the order, increments `processing_attempts`, and commits. `apply_outcome` then locks the same row in the same SQLAlchemy session. The session was created with `expire_on_commit=False`, so the second `SELECT … FOR UPDATE` returned the in-memory object that still said `PENDING`. A second worker that had also claimed the attempt could deduct again or overwrite `CONFIRMED`.

The lock queries now set `populate_existing=True`, which refreshes the identity-map object from the locked row. `test_second_apply_after_confirm_does_not_deduct_again` claims the attempt on two sessions, lets the first confirm, and asserts the second returns stale with one deduction.

The pre-release audit found that this test could pass without the fix. SQLAlchemy's identity map holds objects weakly, so if garbage collection dropped the stale object between the two locks, the second lock loaded a fresh row anyway. The regression tests now keep a strong reference to the row, in variants with ample and exactly sufficient stock. In a disposable copy, removing `populate_existing` from the order lock made both variants fail: with ample stock the order was deducted twice, and with exactly sufficient stock a confirmed order was overwritten as rejected. A third test in the same run, which does not depend on that line, still passed. With the fix in place all three pass.

## Idempotency

The server stores a unique idempotency key and a fingerprint of the normalized customer name and the sorted lines. The same key and payload return the existing order. A different payload returns HTTP 409. The browser keeps that key in `sessionStorage` and sends it again after a lost response. A new key is created only after the user confirms that they are starting another order. That confirmation warns that the first request may already have been saved. Once a key has been sent, the browser never sends a changed payload under it; editing the order after an ambiguous response asks the user to abandon the first submission instead.

## Broker recovery

If RabbitMQ is unavailable, the API returns within an 8-second budget, leaves the order `PENDING`, and records `failed` or `uncertain`. `POST /api/v1/orders/{id}/retry` publishes the same order again. Confirmed and rejected orders return 409. A crash in the gap between commit and a confirmed publish is still possible. There is no automatic sweeper.

## Redis

The dashboard is cache-aside. Invalidation runs after the database commit. A failed invalidation is logged and ignored. Reads fall back to PostgreSQL. The UI says the summary can be stale for up to 30 seconds.

## Pre-release remediation

An independent audit of the release candidate found problems that the tests did not cover. They were fixed before publication:

- The seed decided whether to run by looking up one SKU. Renaming that product made the next start fail with a duplicate key, and the API never started. A `seed_history` marker now records that the seed ran.
- RabbitMQ took its node name from the container id, so recreating the container lost the durable queue and any message in it. The broker now has a fixed hostname.
- Some invalid input reached PostgreSQL and came back as a 500, for example a NUL character, an out-of-range quantity, or a total above the column limit. It is now rejected with a 4xx response in the error envelope.
- After a successful publish, a failure to write the dispatch event could be reported as a publish failure. The response now reports what the broker did, and says when that result was not recorded.
- The unauthenticated API accepted cross-site and DNS-rebinding requests. A small request guard now checks the Host, the origin of state-changing requests, and the body size.
- `make test-backend` ran inside the demo's Compose project and shared its Redis, and the documented smoke cleanup command could resolve to the demo project. Pytest now runs in its own project, and every target that deletes volumes refuses the demo project name. Cypress also checks which project serves its base URL before it stops a broker.

## Verification

Pytest uses PostgreSQL, including concurrent orders and the stale-row regression. One test drives HTTP through FastAPI, RabbitMQ, and a separate worker. Cypress drives the browser against an isolated Compose project and covers a confirmed order, a rejection, an ambiguous create, and a broker stop followed by redispatch.

The coding sessions used a written plan, architecture decisions, and separate review and verifier agents. Those agents did not edit the application. Findings were fixed in the same tree and checked again. AI assistance wrote and revised code. The tests and the reviewers are what made the stock rules hold.

## Trade-offs

Commit-then-publish is simpler than an outbox and leaves a crash window. Manual redispatch is the recovery. Redis is allowed to be stale. The demonstration has no authentication and binds published ports to localhost.

## Limits

This is not exactly-once delivery, not a production certification, and not evidence of a particular throughput. A database outage while recording a final technical failure leaves the order `PENDING`. If the user leaves the new-order page during a request and comes back, a retry is ignored until that request settles; the key is unchanged, so the order is still created at most once.

## License

MIT. See [LICENSE](../LICENSE).
