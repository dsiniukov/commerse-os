# Changelog

## 0.1.0

First version of the local order and inventory demonstration. Release notes: [docs/releases/v0.1.0.md](docs/releases/v0.1.0.md).

- Compose stack with pinned images, migrations, and a seed that runs once per database.
- Product, inventory, order, dashboard, and activity APIs under `/api/v1`.
- Orders commit before a RabbitMQ publish. A separate Celery worker confirms or rejects them.
- Duplicate delivery and a stale SQLAlchemy identity map cannot deduct stock twice.
- Redis dashboard cache with a PostgreSQL fallback.
- React back office with one idempotency key per logical order and bounded polling.
- Pytest, Vitest, and Cypress, including a real broker and worker path.
- GitHub Actions workflow for lint, tests, the production build, and an isolated full stack. It is continuous integration only.
- Released under the MIT License.

### Pre-release remediation

- The seed records a `seed_history` marker, so renaming, editing, or archiving seeded products no longer breaks the next start.
- RabbitMQ has a fixed node name, so the durable queue survives a container recreate.
- Invalid input (NUL characters, lone UTF-16 surrogates, blank or overlong text, out-of-range quantities, stock, adjustments, totals, and page numbers) returns a 4xx response in the error envelope instead of a database error.
- A request guard checks the Host header, the origin of state-changing browser requests, and the body size.
- Order creation and redispatch report the publish outcome honestly when the dispatch event cannot be recorded or the attempt cannot be advanced.
- The publisher confirm timeout is applied on each publish. It was ignored as a transport option.
- Pytest, Cypress, and clean-start checks run in their own Compose projects, and every target that deletes volumes refuses the demo project.
- The production frontend build no longer downloads the Cypress binary. The backend image no longer ships the base image's unused pip.
- The UI explains each dispatch state, locks an ambiguous order until it is retried or abandoned, validates input like the API, and has keyboard-accessible navigation and dialogs.
- Seeded history never has timestamps from the current or a future day. An existing demo volume keeps the timestamps its seed already wrote.
- After a key has been sent, the browser never sends a changed order under it after a conflict or an ambiguous response.
- A create request that settles late, after the user abandoned it and started another order, no longer clears or overwrites the newer order's stored key. A late success shows a notice with that order's number instead of leaving the page.

Known limits are listed in the README. There is no authentication and no exactly-once claim.
