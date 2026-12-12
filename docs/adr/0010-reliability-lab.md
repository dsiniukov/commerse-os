# ADR 0010: Reliability Lab and fault-injection isolation

- Status: Accepted for v0.2.0 (owner approval of V02-M01, 13 Dec 2026). Not implemented yet: until the milestone that implements it is verified, ADRs 0001–0004 describe the running system. Decision D10.
- Date: 2026-12-12

## Context

The v0.2.0 guarantees are claims about crashes, outages, and duplicates. Unit and integration tests with monkeypatching prove the logic, but not the behavior of the real processes, broker, and database together. v0.1.0 already proves one live path (broker stop and start in Cypress and the live broker test). v0.2.0 needs a repeatable, isolated way to break things and check invariants afterward, without endangering the owner's demo data.

## Decision

- **Isolation.** The lab runs only in Compose project `commerse-os-lab` with overlay `compose.lab.yaml`. Every Make target checks the project name with `require_disposable` and refuses `commerse-os`. The overlay publishes the API, the web app, management, and AMQP on lab-only `127.0.0.1` ports, and adds a second relay replica.
- **Runner.** Host-side pytest under `backend/tests/lab/` (marker `lab`, skipped unless `COMMERSE_LAB_PROJECT` is set), run with `uv run --locked`. It uses `httpx` for the API, `docker compose -p commerse-os-lab` for stop, start, kill, and pause, and Kombu for raw message injection. It never calls Docker for any other project.
- **Faults.** External faults only where possible:
  - stop and start RabbitMQ, PostgreSQL, or Redis
  - `kill -s KILL` the relay or the worker
  - `pause` and `unpause` PostgreSQL
  - purge the `orders` queue
  - publish malformed messages
- **In-process fault hooks.** A small set exists for windows that external faults cannot hit deterministically: relay crash after confirm and before mark, and a worker sleep past the hard time limit. They are read from `COMMERSE_FAULTS` and are active only when `COMMERSE_FAULTS_ENABLED=1`. Only `compose.lab.yaml` sets that variable, and the processes log a warning at startup when it is on. Pytest uses monkeypatching for the same windows instead.
- **Invariant checker.** After each scenario and a quiet period, the runner runs the SQL invariants in [failure modes](../reliability/failure-modes.md#lab-invariant-checker) and fails on any violation.
- **Report.** Each run writes a Markdown summary (scenario, faults, timings, invariant results) to `lab-reports/`, which is git-ignored.
- **CI (D10).** Hosted CI runs on every push:
  - every pytest-layer test in `make test`, including the transactional consistency, duplicate-delivery, fencing, and recovery tests listed in [failure modes, CI coverage](../reliability/failure-modes.md#ci-coverage-d10);
  - the broker and Cypress layers in `make e2e`;
  - `make lab-quick` in the full-stack job: broker outage with automatic recovery, relay kill after confirm, two relays, and poison injection, each followed by the invariant checker.

  Only the long scenarios run locally with `make lab`. No critical correctness guarantee is checked only locally.

## Alternatives

- **Toxiproxy or Pumba.** Rejected. These are new images and services. Compose stop, kill, and pause cover the needed faults.
- **Running the lab against the demo project.** Rejected. It would mutate and possibly corrupt the owner's demo data.
- **Fault hooks always compiled in and enabled by configuration alone.** Rejected. A two-variable guard plus a startup warning keeps an accidental demo configuration from enabling crashes.

## Consequences

- Reliability claims in the README point to named lab scenarios and their last observed result.
- The lab adds a few minutes to CI for the quick subset.

## Limitations

- The lab runs on one machine with one PostgreSQL and one RabbitMQ node. It does not test network partitions between hosts or disk loss.
- Timing-dependent scenarios use generous deadlines. A pass shows the behavior happened within the deadline, not a latency guarantee.
