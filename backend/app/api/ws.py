import asyncio
import json
from uuid import UUID

from fastapi import APIRouter, Depends, Query, WebSocket
from sqlalchemy.orm import Session
from starlette.websockets import WebSocketDisconnect

from app.api.deps import get_session_cookie, validate_origin
from app.core.database import get_session
from app.repositories.events import get_events_after_seq, get_latest_seq
from app.repositories.memberships import get_membership

router = APIRouter()


@router.websocket("/rooms/{room_id}")
async def websocket_room_events(
    websocket: WebSocket,
    room_id: UUID,
    after_seq: int = Query(0, ge=0),
    db: Session = Depends(get_session),
):
    # The application includes this router at /ws/v1. Reject unexpected browser
    # origins before upgrading; credentials belong in the session cookie.
    if not websocket.headers.get("origin") or not validate_origin(websocket):
        await websocket.close(code=1008)
        return
    await websocket.accept()
    cursor = after_seq
    ready = False
    try:
        while True:
            session = await get_session_cookie(websocket)
            if not session:
                await websocket.close(code=4401, reason="SESSION_REQUIRED")
                return
            if not get_membership(db, room_id, session.principal_id):
                await websocket.close(code=4404, reason="RESOURCE_NOT_FOUND")
                return
            high_water = get_latest_seq(db, room_id) or 0
            # Buffer one bounded replay page. End the transaction before
            # waiting on a client so that new HTTP events can commit.
            events = get_events_after_seq(db, room_id, cursor, limit=500)
            payloads = [
                {
                    "schema_version": 1,
                    "type": "event",
                    "event_id": str(event.id),
                    "room_id": str(event.room_id),
                    "seq": event.seq,
                    "event_type": event.type,
                    "occurred_at": event.occurred_at.isoformat(),
                    "actor_principal_id": str(event.actor_principal_id) if event.actor_principal_id else None,
                    "payload": json.loads(event.payload),
                }
                for event in events
            ]
            db.rollback()
            if cursor > high_water or (not payloads and cursor < high_water) or any(
                item["seq"] != cursor + offset for offset, item in enumerate(payloads, 1)
            ):
                await websocket.send_json({"type": "recovery.required", "reason": "cursor"})
                await websocket.close(code=4409)
                return
            for item in payloads:
                await websocket.send_json(item)
                cursor = item["seq"]
            if cursor < high_water:
                continue
            if not ready:
                await websocket.send_json({"type": "connection.ready", "after_seq": cursor})
                ready = True
            try:
                incoming = await asyncio.wait_for(websocket.receive_text(), timeout=1)
            except TimeoutError:
                continue
            if incoming == "ping":
                await websocket.send_json({"type": "heartbeat.ack"})
            else:
                await websocket.close(code=1008, reason="READ_ONLY")
                return
    except WebSocketDisconnect:
        return
