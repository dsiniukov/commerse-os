from fastapi.testclient import TestClient

from app.main import app


def test_live_does_not_require_dependencies() -> None:
    client = TestClient(app, base_url="http://localhost")
    response = client.get("/health/live")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
