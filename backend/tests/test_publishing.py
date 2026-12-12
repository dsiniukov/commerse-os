import socket
import uuid

import pytest
from kombu import Connection
from kombu.exceptions import OperationalError

from app.modules.orders import publishing


def _wrapped_by_kombu(error: OSError) -> OperationalError:
    """Raise the error through kombu's own wrapper, as a publish with retry=True does."""
    connection = Connection("amqp://guest:guest@broker.invalid:5672//")
    try:
        with connection._reraise_as_library_errors():
            raise error
    except OperationalError as wrapped:
        return wrapped
    raise AssertionError("kombu did not wrap the socket error")


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        # Docker Engine on Linux, broker container stopped: the name is gone from the network.
        (socket.gaierror(socket.EAI_AGAIN, "Temporary failure in name resolution"), "failed"),
        # Docker Desktop, broker container stopped.
        (socket.gaierror(socket.EAI_NONAME, "Name or service not known"), "failed"),
        (ConnectionRefusedError(111, "Connection refused"), "failed"),
        # The connection existed, so a message may already be queued.
        (ConnectionResetError(104, "Connection reset by peer"), "uncertain"),
        (TimeoutError("timed out"), "uncertain"),
    ],
    ids=["eai-again", "eai-noname", "refused", "reset", "timeout"],
)
def test_publish_error_classification(
    monkeypatch: pytest.MonkeyPatch, error: OSError, expected: str
) -> None:
    wrapped = _wrapped_by_kombu(error)
    assert wrapped.__cause__ is error

    def send(order_id: uuid.UUID, attempt: int) -> None:
        raise wrapped

    monkeypatch.setattr(publishing, "_send", send)
    outcome = publishing.publish_order_task(uuid.uuid4(), 2)
    assert (outcome.status, outcome.attempt) == (expected, 2)
    assert outcome.detail
