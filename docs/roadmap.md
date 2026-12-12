# Roadmap

commerse-os is a local order and inventory demonstration. This roadmap lists released and planned versions. Planned items are proposals until the repository owner approves them. A release is described by its release notes, not by this page.

## Released

### v0.1.0: Local order and inventory back office

Released 12 Dec 2026 on commit `61ff46f`. [Release notes](releases/v0.1.0.md) and [implementation plan](implementation-plan.md).

- Compose stack, migrations, and a seed that runs once.
- Catalog, inventory, orders, dashboard, and activity.
- Commit-then-publish dispatch with publisher confirms, a separate Celery worker, and row-locked, idempotent, all-or-nothing stock processing.
- Manual redispatch for orders whose publication failed or was uncertain.

## In planning

### v0.2.0: Reliable Event Processing

Plan: [releases/v0.2.0-plan.md](releases/v0.2.0-plan.md). Status: V02-M01 approved on 13 Dec 2026, with all decisions D1–D14. V02-M02 starts only after the owner authorizes it.

| Milestone | Outcome | Status |
| --- | --- | --- |
| V02-M01 | Architecture, failure analysis, ADRs 0005–0010, test matrix, migration plan, runbook | Approved |
| V02-M02 | Outbox table, model, and claim and fencing repository | Not started |
| V02-M03 | Outbox relay (a new Compose service on the existing image), atomic create and redispatch, legacy pending recovery | Not started |
| V02-M04 | Consumer hardening, dead-letter queue, failure registry, stuck detection | Not started |
| V02-M05 | Event Management API and UI with guarded replay | Not started |
| V02-M06 | Correlation ids, structured logs, metrics, relay health | Not started |
| V02-M07 | Reliability Lab with fault injection and invariant checks | Not started |
| V02-M08 | Release candidate, upgrade rehearsal, documentation | Not started |

Guarantees v0.2.0 aims for:

- An accepted order always has a durable dispatch request.
- Publication resumes on its own after broker or relay failures.
- Stock is deducted at most once per order.
- Failures are recorded and can be replayed through a guarded path.

It does not claim exactly-once delivery. Details are in [failure modes](reliability/failure-modes.md).

## Not planned

These stay out of scope unless a future plan says otherwise: authentication, payments, multi-tenancy, storefronts, Kafka, Airflow, machine learning, cloud deployment, microservices, and WebSockets.

## Candidates after v0.2.0

These are listed for discussion only and are not commitments:

- Configurable retention and archival policies for `outbox_events` and `processing_failures` (deferred by D13; v0.2.0 keeps everything).
- `LISTEN/NOTIFY` wake-up for lower relay latency.
- An inbox table, if a consumer gains a side effect that no row-locked state transition guards.
- Quorum queues with delivery limits.
