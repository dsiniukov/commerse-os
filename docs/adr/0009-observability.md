# ADR 0009: Basic observability without new services

- Status: Accepted for v0.2.0 (owner approval of V02-M01, 13 Dec 2026). Not implemented yet: until the milestone that implements it is verified, ADRs 0001–0004 describe the running system. Decisions D7 and D8.
- Date: 2026-12-12

## Context

v0.1.0 logs `key=value` lines with `order_id` and `attempt`. It has no request or correlation id, no metrics, and no way to see whether the outbox is draining. v0.2.0 adds an asynchronous hop (API → outbox → relay → broker → worker). Following one order through it needs a shared identifier, and operating it needs a few numbers.

## Decision

**Correlation**

- An ASGI middleware accepts `X-Request-ID` when it is a UUID, otherwise generates one, stores it in a context variable, and echoes it on the response.
- The create and redispatch transactions store it as the outbox event's `correlation_id`. Replay sets `causation_id` to the registry entry id.
- The relay sends `correlation_id` as a message header. The worker restores it into its context variable for the task's duration.
- A logging filter adds `request_id`, `correlation_id`, `event_id`, and `order_id` when present. Order events and registry entries store `correlation_id`.

**Structured logs**

- Keep the `key=value` formatter as the default, and add `LOG_FORMAT=json` for one JSON object per line with the same fields (owner decision D8).
- Never log credentials, broker URLs with passwords, or request bodies.

**Metrics**

- `GET /metrics` on the API serves the Prometheus text format, rendered by hand. It needs no new dependency (owner decision D7).
- Values are database-derived gauges, computed per scrape with indexed queries under a 10-second `statement_timeout`, so they are correct across API, relay, and worker processes.
- **Publication backlog** (owned by the relay, retried automatically):
  - `commerse_outbox_events{status}`
  - `commerse_outbox_retrying_events`: `PENDING` with `publish_attempts > 0`
  - `commerse_outbox_oldest_pending_age_seconds`
  - `commerse_outbox_max_publish_attempts`
  - `commerse_outbox_dead_events`
- **Processing backlog** (published, waiting for the worker):
  - `commerse_processing_backlog_orders`
  - `commerse_processing_backlog_oldest_age_seconds`: age since `published_at`
  - `commerse_processing_stuck_orders`: older than `COMMERSE_STUCK_PROCESSING_SECONDS`
- **Failures:** `commerse_failures{status,kind}`.
- **Orders:** `commerse_orders{status}`.
- **Relay health:**
  - `commerse_relay_heartbeat_age_seconds{relay_id}`
  - `commerse_relay_published_total{relay_id}`, `commerse_relay_publish_failures_total{relay_id}`, and `commerse_relay_claims_lost_total{relay_id}`, from heartbeat counters
- **Broker queue diagnostics.** `orders` and `orders.dead` ready, unacknowledged, and consumer counts are not metrics. They come from the management API with a 5-second timeout and appear only in `/api/v1/events/stats` and in the detector's diagnostics. If the broker is unreachable they read "unknown", and the endpoint still answers.
- **Log event names** that a reader can search for: `publication retry scheduled`, `publication delayed`, `publication dead`, `claim lost`, `duplicate or stale task skipped`, `dead letter recorded`, `stuck processing detected`, `undispatched pending detected`, `legacy order recovered`.
- `GET /api/v1/events/stats` returns the same numbers as JSON for the UI.
- `/metrics` is served on the API port only. It is not proxied by Nginx, so it is not on the browser origin.

**Health.** `/health/ready` adds `relay` (`ok`, `stale`, or `absent`, from heartbeat age; added in M03 with the heartbeat table) and `dead_letter` (`configured`, `unconfigured`; added in M04 with the policy) details. Readiness still depends only on PostgreSQL.

## Alternatives

- **`prometheus_client`.** Rejected for now. It adds a dependency, and per-process counters across Celery prefork children need its multiprocess mode and a shared directory. Database gauges avoid both.
- **Prometheus and Grafana containers in Compose.** Rejected. These are new services the demo does not need. The text endpoint works with any scraper the owner runs.
- **OpenTelemetry tracing.** Rejected for v0.2.0. It needs SDKs and a collector. Correlation ids give most of the value here.

## Consequences

- One order can be traced across processes with a single id in logs and in the UI.
- Metrics cost a few indexed queries per scrape.
- Latency histograms (publish time, processing time) are not available as metrics. They stay in log fields (`processing_duration_ms`).

## Limitations

- No alerting. Thresholds are documented for a reader, not enforced.
- No authentication on `/metrics`. It is bound to `127.0.0.1` like the rest of the demo.
