# ADR 0001: Modular monolith

- Status: Accepted
- Date: 2026-12-04

## Context

commerse-os must show a real order workflow within a short proof of concept. The API and the worker share one database and one set of business rules.

## Decision

Use one Python codebase. FastAPI and the Celery worker are separate processes built from the same image. Domain code lives in modules (`products`, `orders`, `inventory`, `dashboard`, `activity`). HTTP handlers stay thin. Services own business rules and transactions.

## Alternatives

- Microservices per domain. Rejected because the POC does not need independent deploys, and they would add network and consistency work without helping the demo.
- A single process that runs the API and the worker together. Rejected because the plan requires a separate worker so task delivery is visible.

## Consequences

Shared SQLAlchemy models and service functions keep inventory rules in one place. The worker must dispose inherited database pools after prefork. Operational boundaries are process boundaries, not network boundaries.

## Limitations

The codebase is not a production platform layout. Splitting a module out later would be a new decision.
