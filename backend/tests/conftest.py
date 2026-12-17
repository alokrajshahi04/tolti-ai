import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.engine import URL

from app.core.database import SessionLocal, engine
from app.main import app

@pytest.fixture(autouse=True)
def setup_test_db(tmp_path, monkeypatch):
    # Isolate *all* sessions, including helpers that do not use Depends().
    url = URL.create("sqlite", database=str(tmp_path / "fresh" / "test.db"))
    test_engine = create_engine(url, connect_args={"check_same_thread": False})
    monkeypatch.setattr("app.main.engine", test_engine)
    SessionLocal.configure(bind=test_engine)
    try:
        yield
    finally:
        SessionLocal.configure(bind=engine)
        test_engine.dispose()


@pytest.fixture
def client():
    with TestClient(app) as c:
        yield c


def create_session(client: TestClient, display_name: str = "Tester") -> dict:
    r = client.post("/api/v1/sessions", json={"display_name": display_name})
    assert r.status_code == 201, r.text
    data = r.json()
    assert "session_token" in data
    return data


def auth_headers(client: TestClient, session_token: str) -> dict:
    return {"Cookie": f"tolti_session={session_token}"}


def create_room(client: TestClient, session_token: str, name: str = "Test room") -> dict:
    r = client.post(
        "/api/v1/rooms",
        json={"name": name},
        headers=auth_headers(client, session_token),
    )
    assert r.status_code == 201, r.text
    return r.json()
