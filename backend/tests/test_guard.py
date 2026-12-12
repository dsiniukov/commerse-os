import pytest

from app.api.guard import _hostname


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        ("localhost", "localhost"),
        ("127.0.0.1:8000", "127.0.0.1"),
        ("api:8000", "api"),
        ("[::1]", "[::1]"),
        ("[::1]:8000", "[::1]"),
        ("::1", "::1"),
        ("[::1", "[::1"),
    ],
)
def test_hostname_drops_only_the_port(header: str, expected: str) -> None:
    assert _hostname(header) == expected
