"""Request checks for an unauthenticated API that listens on localhost.

The demo has no authentication, so any web page the operator visits could try to
reach it. This middleware applies three cheap checks before routing:

- The Host header must name an allowed host. This blocks DNS-rebinding pages,
  whose requests carry the attacker's hostname.
- A state-changing browser request must be same-origin. Browsers send
  Sec-Fetch-Site and Origin; non-browser clients such as curl and tests send
  neither and are not affected.
- Query parameters must not contain NUL characters, which PostgreSQL rejects.
- Request bodies are limited. A declared Content-Length over the limit is refused
  before the body is read; a body streamed without one stops being read at the
  limit. Both answer 413 in the error envelope. (FastAPI's own max_body_size
  answers in plain text, so it is not used.)

Responses use the API error envelope.
"""

import json
from urllib.parse import parse_qsl, urlsplit

from fastapi import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
SAFE_FETCH_SITES = frozenset({"same-origin", "none"})


def _header(scope: Scope, name: bytes) -> str | None:
    for key, value in scope.get("headers", []):
        if key == name:
            return value.decode("latin-1")
    return None


def _hostname(host_header: str) -> str:
    """The Host header without its optional port. An IPv6 literal keeps its brackets."""
    if host_header.startswith("["):
        end = host_header.find("]")
        return host_header[: end + 1] if end != -1 else host_header
    return host_header.rsplit(":", 1)[0] if host_header.count(":") == 1 else host_header


async def _send_error(
    send: Send, status: int, code: str, message: str, details: list[object] | None = None
) -> None:
    body = json.dumps({"code": code, "message": message, "details": details or []}).encode()
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


class RequestGuardMiddleware:
    def __init__(self, app: ASGIApp, allowed_hosts: frozenset[str], max_body_bytes: int) -> None:
        self.app = app
        self.allowed_hosts = allowed_hosts
        self.max_body_bytes = max_body_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        host_header = _header(scope, b"host") or ""
        if _hostname(host_header).lower() not in self.allowed_hosts:
            await _send_error(send, 400, "invalid_host", "The Host header is not allowed.")
            return

        if scope["method"] in UNSAFE_METHODS:
            fetch_site = _header(scope, b"sec-fetch-site")
            origin = _header(scope, b"origin")
            if fetch_site is not None and fetch_site.lower() not in SAFE_FETCH_SITES:
                await _send_error(
                    send, 403, "cross_site_request", "Cross-site requests cannot change data."
                )
                return
            if origin is not None and (
                origin == "null" or urlsplit(origin).netloc.lower() != host_header.lower()
            ):
                await _send_error(
                    send, 403, "cross_site_request", "Cross-site requests cannot change data."
                )
                return

        declared = _header(scope, b"content-length")
        if declared is not None and declared.isdigit() and int(declared) > self.max_body_bytes:
            await _send_error(
                send, 413, "request_too_large", "The request body is larger than allowed."
            )
            return

        query = scope.get("query_string", b"").decode("latin-1")
        if query:
            for key, value in parse_qsl(query, keep_blank_values=True):
                if "\x00" in key or "\x00" in value:
                    await _send_error(
                        send,
                        422,
                        "validation_error",
                        "Request validation failed.",
                        [
                            {
                                "type": "value_error",
                                "loc": ["query", key.replace("\x00", "")],
                                "msg": "must not contain NUL characters",
                            }
                        ],
                    )
                    return

        received = 0
        limit = self.max_body_bytes

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    # Raised inside the endpoint's body read, so the API's HTTP
                    # exception handler turns it into the 413 envelope.
                    raise HTTPException(413, "The request body is larger than allowed.")
            return message

        await self.app(scope, limited_receive, send)
