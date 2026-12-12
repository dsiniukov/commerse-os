# commerse-os agent instructions

commerse-os is a local B2B order and inventory proof of concept. The name stays exactly `commerse-os`. It is a modular monolith: a React back office, one FastAPI codebase, a separate Celery worker, PostgreSQL, RabbitMQ, and Redis. `docker compose up --build` is the demo path. Authentication, payments, microservices, and WebSockets are out of scope. A transactional outbox was out of scope for v0.1.0; v0.2.0 adds one (see the v0.2.0 section below).

## Sources of truth

Read these before changing behavior. Do not restate them into a second specification.

1. The approved plan. Its tracked copy, `docs/implementation-plan.md`, is the v0.1.0 living checklist. The original draft lives in the owner's untracked local tooling (`.cursor/plans/`) and is not needed to work in this repository.
2. Accepted decisions: `docs/adr/`.
3. This file, for agent workflow only.

If a chat, rule, or skill conflicts with the plan or an ADR, the plan and ADRs win. Record a real deviation in the current release's living plan (`docs/implementation-plan.md` for v0.1.0, `docs/releases/v0.2.0-plan.md` for v0.2.0). Do not invent a new architecture decision to get past a task.

## Engineering principles

- Build one milestone at a time and keep a working vertical slice: Compose and database, catalog and inventory, asynchronous orders, the React UI, then correctness tests and documentation.
- Put transaction boundaries and business rules in service functions. Keep HTTP handlers thin.
- Prefer a failing check over a prompt that claims the check passed.
- Cut optional UI (theme, extra charts, advanced filters, URL-synced filters, animation) before cutting correctness, startup, or the broker path.
- Do not expand the product. The plan lists what is out of scope.

## Development and verification

1. Inspect the plan section and the ADR that match the change.
2. Inspect the existing code and the current `Makefile` targets.
3. Implement only that slice.
4. Run the narrowest real command (`make lint`, `make test`, or a single pytest/vitest file).
5. For UI changes, exercise the flow in the browser against the API and worker.
6. Update the current release's living plan (see above) only for items you actually verified.
7. When the owner's local tooling is present (`.cursor/skills/`, `.agents/skills/`; untracked), use its `implement-feature` skill for feature work and its `verify-release` skill before calling a milestone or the release done. Without it, follow steps 1–6 and the plan's gates.
8. Where reviewer agents are configured locally (`backend-reviewer`, `frontend-reviewer`, `verifier`), ask a reviewer to review domain changes and the verifier to run gates. Reviewers are read-only. The verifier may run tests and builds and must not edit the application or weaken tests.

`make down` stops containers and does not delete volumes. A clean-start check uses Compose project name `commerse-os-smoke` so the demo volumes stay in place. Do not run `docker compose down -v` on the default project unless the user approves it.

## Critical business invariants

- Stock quantity never goes negative. An order is fulfilled completely or not at all. The same order never deducts inventory twice.
- The server computes prices and totals with `Decimal` from current catalog prices and stores those snapshots. The API emits decimal strings. The client total is a preview.
- Persist the `PENDING` order and commit before publishing to RabbitMQ. Do not hold a database transaction open across publication.
- Publish with publisher confirms and an 8-second budget. Responses distinguish `confirmed`, `failed`, and `uncertain`. Duplicate delivery stays safe.
- A worker processes only `PENDING` for the matching `dispatch_attempt`. A stale technical failure must not overwrite `CONFIRMED` or `REJECTED`.
- The same idempotency key and payload return the existing order. The same key with a different payload returns HTTP 409. The browser reuses one key across retries of the same logical order.
- Redis is a 30-second dashboard cache. Cache failures are logged and ignored. Product and order operations keep working when Redis is down. `/health/ready` depends on PostgreSQL.
- Restarting the stack must not insert duplicate seed rows or deduct historical stock again.
- Order status in PostgreSQL is authoritative. Celery has no result backend.

## Backend and frontend standards

Backend: Python 3.13, typed code, Ruff, Pydantic v2, sync SQLAlchemy 2.x, one session per request or task, `pool_pre_ping=True`, and `engine.dispose(close=False)` after a Celery prefork. Whitelist sort fields. Return safe error messages.

Frontend: TypeScript strict, TanStack Query for server state, React state for UI state, React Hook Form and Zod, accessible dialogs and tables, skeletons, empty states, and error states with retry. Do not confirm an order or change displayed stock before the server does. Poll a pending order every 1 second for 15 seconds, then every 3 seconds, and stop automatic polling around 60 seconds or as soon as the status is terminal.

The owner's local tooling may add detail in `.cursor/rules/` (untracked). This file and the ADRs take precedence.

## Testing requirements

Concurrency and transaction tests use PostgreSQL and separate sessions, not SQLite. At least one integration test or the Docker smoke path must use RabbitMQ and a separate Celery worker, not eager mode.

Pytest owns database behavior. Vitest and Testing Library own component behavior. Cypress owns the running browser and same-origin API. `make e2e-smoke` reads the demo. `make e2e-api` uses Compose project `commerse-os-cypress` and must not truncate or delete the demo volumes.

Required behavior is listed in the plan's test section: catalog validation, server-side totals, idempotent and concurrent creates, all-or-nothing stock, duplicate delivery, stale failure handling, Redis loss, bounded publish failure, and redispatch after the broker returns. The frontend keeps a same-key retry test, status rendering, `tsc --noEmit`, a production build, and Cypress coverage for the behavior that exists.

Do not delete or weaken a test to make a gate pass. Do not mock the behavior a test was added to prove.

## Security constraints

The demo has no authentication and binds published ports to `127.0.0.1`. Demo credentials belong only in Compose defaults and `.env.example`. Do not commit real secrets, and do not treat `.gitignore` or `.cursorignore` as secret storage. Do not put stack traces or broker internals in API responses. The README must say the stack is a local demonstration and must not be exposed to the public internet as-is.

## Git workflow

The repository owner controls Git. Agents use read-only Git commands for inspection and leave every change uncommitted. Agents must not stage files, commit, push, create branches, tags, releases, or pull requests, merge, rebase, amend, or rewrite history, change Git identity or configuration, force-add ignored files, or discard owner changes. End each milestone report with suggested commit boundaries and messages. The owner aims for one logical commit per completed milestone.

Never commit `.env` or other secrets. Local tooling directories (`.cursor/`, `.agents/`, `.codex/`) and `private/` stay ignored.

## Definition of done

A slice is done only when its plan exit check was executed and the observed result matches the claim. The release is done only when the plan's definition of done holds: one-command startup, migrated and seeded data, live UI, atomic idempotent processing through a separate worker, Redis used as a real cache, critical tests, a production frontend build, and documentation that matches the running system.

## Completion reporting

Report commands, exit codes, and what was not run. Say when a check could not be run because a tool or service is missing. Do not mark a plan checkbox for an unverified item. Do not describe a target as passing because it has not been implemented yet. `make` gates are fail-closed until the milestone that adds each tool.

## v0.2.0: Reliable Event Processing

This section adds rules for v0.2.0 work. It does not remove any rule above. Where it is stricter, it wins for v0.2.0 work.

### Sources of truth for v0.2.0

1. `docs/releases/v0.2.0-plan.md` is the v0.2.0 plan and living checklist (owner-approved on 13 Dec 2026). `docs/implementation-plan.md` and `docs/releases/v0.1.0.md` remain the v0.1.0 record and are not edited for v0.2.0.
2. ADRs 0005–0010 are accepted. Until the milestone that implements an ADR is verified, ADRs 0001–0004 and the invariants above describe the running system.
3. `docs/reliability/` holds the failure-mode matrix, the acceptance test IDs (R-01 to R-48), the state diagrams, and the migration plan. Cite those IDs in reports instead of restating them.

### Milestones

- Work on exactly one milestone (V02-M01 to V02-M08) at a time, in plan order. Stop when it is complete and report. Do not start the next milestone without the owner's explicit approval.
- Do not implement an open owner decision (D1–D14 in the plan) differently from what the owner approved. If a decision is still open when a milestone needs it, stop and ask.
- Each milestone must leave the repository coherent: gates green, docs matching what runs, and no half-wired feature reachable from the UI.

### Git

"Git workflow" above applies unchanged to v0.2.0. The owner reviews, stages, and commits each milestone personally.

### Invariants that change in V02-M03

When V02-M03 is verified, and with the owner's approval of the wording, the two publication invariants above are replaced as listed in section 9 of the plan. In short:

- The order and its outbox event commit in one transaction.
- Only the relay publishes dispatch requests, with confirms and an 8-second per-publish budget. The worker's Celery retries are unchanged.
- Create and retry responses report `queued`.

Every other invariant above stays unchanged. Exactly-once delivery is never claimed.

### Tests for v0.2.0

- A v0.1.0 test whose expected behavior changes by design may be replaced only by a test that asserts the old guarantee plus the new one. Record the replacement in the plan. This is not permission to weaken or delete tests.
- Outbox, relay, and claim tests use PostgreSQL with separate sessions or threads, never SQLite.
- Broker-level claims (dead lettering, poison messages, relay publication) need the live broker test or the Reliability Lab, not mocks alone.
- The Reliability Lab runs only in Compose project `commerse-os-lab`. It never targets `commerse-os`.
- Fault-injection hooks are active only when both `COMMERSE_FAULTS_ENABLED=1` and `COMMERSE_FAULTS` are set. Only `compose.lab.yaml` sets them.
