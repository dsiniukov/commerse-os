from types import SimpleNamespace

from app.modules.orders.service import NOT_RECORDED, dispatch_for


def test_dispatch_projection_ignores_an_older_attempt() -> None:
    order = SimpleNamespace(dispatch_attempt=2, status="PENDING")
    events = [
        SimpleNamespace(event_type="dispatch_failed", details={"attempt": 1, "detail": "down"}),
    ]
    result = dispatch_for(order, events)  # type: ignore[arg-type]
    # Attempt 2 was committed before publication and has no recorded result.
    assert result.status == "uncertain"
    assert result.attempt == 2
    assert result.detail == NOT_RECORDED


def test_dispatch_projection_without_an_attempt_is_not_dispatched() -> None:
    order = SimpleNamespace(dispatch_attempt=0, status="PENDING")
    result = dispatch_for(order, [])  # type: ignore[arg-type]
    assert (result.status, result.attempt, result.detail) == ("not_dispatched", 0, NOT_RECORDED)


def test_dispatch_projection_uses_the_current_attempt() -> None:
    order = SimpleNamespace(dispatch_attempt=2, status="PENDING")
    events = [
        SimpleNamespace(event_type="dispatch_failed", details={"attempt": 1, "detail": "down"}),
        SimpleNamespace(event_type="dispatch_confirmed", details={"attempt": 2, "detail": None}),
    ]
    result = dispatch_for(order, events)  # type: ignore[arg-type]
    assert result.status == "confirmed"
    assert result.attempt == 2
