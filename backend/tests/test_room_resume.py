from fastapi.testclient import TestClient
import pytest
from starlette.websockets import WebSocketDisconnect

from tests.conftest import create_session, create_room

ORIGIN = {"origin": "http://localhost:3000"}


def test_room_picker_current_session_and_logout(client: TestClient):
    owner = create_session(client, "Member")
    assert client.get("/api/v1/sessions/current").json()["display_name"] == "Member"
    room = create_room(client, owner["session_token"])
    response = client.get("/api/v1/rooms").json()
    assert [row["id"] for row in response["items"]] == [room["id"]]
    res = client.delete("/api/v1/sessions/current", params={"csrf_token": owner["csrf_token"]})
    assert res.status_code == 204
    assert not client.cookies.get("tolti_session")
    assert client.get("/api/v1/sessions/current").status_code == 401


def test_room_replay_and_resume(client: TestClient):
    owner = create_session(client)
    room = create_room(client, owner["session_token"])
    path = f"/ws/v1/rooms/{room['id']}"
    with client.websocket_connect(path, headers=ORIGIN) as socket:
        first = socket.receive_json()
        assert first["type"] == "event" and first["seq"] == 1
        assert socket.receive_json() == {"type": "connection.ready", "after_seq": 1}
        socket.send_text("ping")
        assert socket.receive_json()["type"] == "heartbeat.ack"
    with client.websocket_connect(path + "?after_seq=1", headers=ORIGIN) as socket:
        assert socket.receive_json()["type"] == "connection.ready"
    with client.websocket_connect(path + "?after_seq=999", headers=ORIGIN) as socket:
        assert socket.receive_json()["type"] == "recovery.required"


def test_room_membership_and_origin(client: TestClient):
    owner = create_session(client)
    room = create_room(client, owner["session_token"])
    path = f"/ws/v1/rooms/{room['id']}"
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(path, headers={"origin": "https://other.invalid"}):
            pytest.fail("Unrecognized origin must not be accepted")
    create_session(client, "Another member")
    assert client.get("/api/v1/rooms").json()["items"] == []
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect(path, headers=ORIGIN) as socket:
            socket.receive_json()
    assert exc.value.code == 4404


def test_idle_stream_sees_new_join_and_stops_on_logout(client: TestClient):
    owner = create_session(client)
    room = create_room(client, owner["session_token"])
    path = f"/ws/v1/rooms/{room['id']}?after_seq=1"
    invite = client.post(f"/api/v1/rooms/{room['id']}/invites").json()
    with client.websocket_connect(path, headers=ORIGIN) as socket:
        assert socket.receive_json()["type"] == "connection.ready"
        create_session(client, "Viewer")
        joined = client.post("/api/v1/rooms/join", json={"invite_token": invite["token"]})
        assert joined.status_code == 200
        event = socket.receive_json()
        assert event["seq"] == 2 and event["event_type"] == "membership.joined"
        assert event["actor_principal_id"] == joined.json()["principal_id"]
        logout = client.delete(
            "/api/v1/sessions/current",
            headers={"Cookie": f"tolti_session={owner['session_token']}"},
            params={"csrf_token": owner["csrf_token"]},
        )
        assert logout.status_code == 204
        with pytest.raises(WebSocketDisconnect) as exc:
            socket.receive_json()
        assert exc.value.code == 4401
