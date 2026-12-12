# Operator runbook: dispatch backlogs and guarded recovery

Status: planned for v0.2.0 (V02-M01). The API and UI steps exist from V02-M05, the metrics from V02-M06. Until then, the equivalent SQL reads are given. This runbook implements owner decision D5: **the system never creates a new processing attempt on its own for an order whose publication succeeded.** A person decides, using the diagnostics below.

## 1. Know which backlog you are looking at

| Backlog | Meaning | Who acts | Where to see it |
| --- | --- | --- | --- |
| Publication | Outbox events `PENDING` or `IN_FLIGHT`. Not yet confirmed by RabbitMQ. | The relay, automatically, with retries capped at 60 s (D3) | Order dispatch status `queued`, `publishing`, `retrying`. Events page filter "Retrying". `commerse_outbox_*` metrics. Log `publication delayed`. |
| Publication, dead | Outbox events `DEAD` (permanent failure) | The operator | Dispatch status `failed`. Registry kind `publish_dead`. Log `publication dead`. |
| Processing | Event `PUBLISHED`, order still `PENDING` | The worker, automatically | `commerse_processing_backlog_*` metrics. Events stats. |
| Stuck processing | Processing backlog older than `COMMERSE_STUCK_PROCESSING_SECONDS` (default 300) | The operator, after diagnosis | Registry kind `stuck_processing`. `commerse_processing_stuck_orders`. Log `stuck processing detected`. |
| Undispatched | `PENDING` order with no outbox event for its current attempt (upgrade window only) | The legacy sweep, then the operator | Registry kind `undispatched_pending` |

Do not act on a publication backlog by redispatching. The relay is already retrying. Fix the broker or the relay instead.

## 2. Guarded recovery of a stuck order

1. **Find it.** Use the Events page, Failures tab, kind `stuck_processing`, or:

   ```sql
   SELECT order_id, dispatch_attempt, first_seen_at
   FROM processing_failures
   WHERE kind = 'stuck_processing' AND status = 'OPEN';
   ```

2. **Confirm it is still stuck.** Open the order. If it is `CONFIRMED`, `REJECTED`, or `FAILED`, it finished on its own: resolve the entry with a note and stop.
3. **Read the queue diagnostics** shown with the entry (`orders` ready, unacknowledged, and consumer counts):
   - **consumers = 0:** no worker is consuming. Start or fix the worker (`docker compose ps worker`, `docker compose logs worker`). The queued message will be processed. Do not replay.
   - **ready > 0:** a worker backlog. Wait and watch the processing backlog metric fall. Do not replay.
   - **unacknowledged > 0:** a worker is processing, or is stuck in a task. Check the worker logs for this `order_id` and correlation id. Wait at least the hard time limit (30 s) for a requeue. Do not replay yet.
   - **consumers > 0, ready = 0, unacknowledged = 0, order still `PENDING`:** the message for this attempt is gone (purged queue, lost volume, an acknowledged-but-unrecorded failure). Go to step 4.
   - **Diagnostics "unknown"** (management API unreachable): check RabbitMQ health first. Do not replay on unknown diagnostics.
4. **Replay.** Use Replay on the entry. The UI sends `expected_dispatch_attempt` equal to the attempt you inspected. The API:
   - refuses with 409 if the order became terminal, the attempt changed, or the entry was already replayed;
   - otherwise creates a new attempt through the outbox (`origin = replay`, `causation_id` = entry id) and marks the entry `REPLAYED`.

   A late message for the old attempt, if it ever arrives, is skipped as stale.
5. **Verify.** The order moves through `queued` and `confirmed` to a terminal status, normally within seconds. Stock changes at most once, guaranteed by the worker guard.

## 3. Other findings

- **`publish_dead`:**
  1. Read `error_code`.
  2. For `payload_invalid`, `unknown_event_type`, `unknown_schema_version`, or `message_too_large`, fix the cause, then requeue the event (allowed only for the current attempt of a `PENDING` order) or redispatch the order.
  3. For `unclassified`, read the relay logs for that `event_id` before requeueing.
- **`processing_exhausted`:** the order is `FAILED`. Check the worker logs for the cause (database errors, lock timeouts). Replay when the cause is gone.
- **`dead_lettered`:** a valid message was rejected (unrecordable failure or unpublished retry). The drain already marked the order `FAILED` if it was still pending at that attempt. Replay after checking the cause.
- **`poison_message`:** inspect `payload_excerpt`. There is no order to replay. Resolve or ignore with a note.
- **`undispatched_pending`:** run `docker compose run --rm init`, or the recovery command (`python -m app.scripts.recover_pending --dry-run`, then without `--dry-run`). Then resolve the entry if the order now has an outbox event.

## 4. What never to do

- Never republish a message by hand into `orders` or move one from `orders.dead` back to `orders`. Use replay, which is audited and attempt-guarded.
- Never update `orders.status`, `dispatch_attempt`, or `outbox_events` rows by hand on the demo database.
- Never purge `orders.dead` before its messages are recorded. Check `commerse_failures` and the drain log first.
