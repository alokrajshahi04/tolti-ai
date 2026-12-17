"""Serve the phase-one room rehearsal on loopback with a fresh temporary database."""

import argparse
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--port", type=int, default=5173)
    port = args.parse_args().port
    if not 1024 <= port <= 65535:
        args.error("choose a local port from 1024 to 65535")
    origin = f"http://127.0.0.1:{port}"
    html_path = Path(__file__).resolve().parents[2] / "frontend" / "dist" / "index.html"
    if not html_path.is_file():
        args.error("build frontend/dist/index.html first: cd frontend && npm run build")

    with TemporaryDirectory(prefix="tolti-local-preview-") as temp:
        # Preview never touches a development, staging or production database.
        # Override configurable secrets before importing the existing application.
        os.environ.update(
            DATABASE_URL=f"sqlite:///{Path(temp) / 'rooms.db'}",
            ENVIRONMENT="development",
            ALLOWED_ORIGINS=origin,
            MODAL_API_KEY="",
            MODAL_APP_NAME="",
        )
        from fastapi import FastAPI, Request
        from fastapi.responses import HTMLResponse, RedirectResponse, Response
        from starlette.middleware.trustedhost import TrustedHostMiddleware
        from app.main import app as backend

        app = FastAPI(
            lifespan=backend.router.lifespan_context,
            docs_url=None,
            redoc_url=None,
            openapi_url=None,
        )
        app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1"])

        # Deliberately exclude providers and unrelated workflow or admin routes.
        from app.api.invites import create_invite
        from app.api.rooms import create_room_route, get_room_snapshot, join_room, list_rooms
        from app.api.sessions import create_session_endpoint, delete_current_session, get_current_session
        from app.api.ws import websocket_room_events

        room_routes = [
            ("/sessions", "POST", create_session_endpoint, 201),
            ("/sessions/current", "GET", get_current_session, 200),
            ("/sessions/current", "DELETE", delete_current_session, 204),
            ("/rooms", "POST", create_room_route, 201),
            ("/rooms", "GET", list_rooms, 200),
            ("/rooms/join", "POST", join_room, 200),
            ("/rooms/{room_id}/snapshot", "GET", get_room_snapshot, 200),
            ("/rooms/{room_id}/invites", "POST", create_invite, 200),
        ]
        for route, method, endpoint, status in room_routes:
            app.add_api_route("/api/v1" + route, endpoint, methods=[method], status_code=status)
        app.add_api_websocket_route("/ws/v1/rooms/{room_id}", websocket_room_events)

        @app.middleware("http")
        async def preview_headers(request: Request, call_next):
            if request.method not in {"GET", "HEAD"} and request.headers.get("origin") != origin:
                return Response(status_code=403)
            response = await call_next(request)
            response.headers["Cache-Control"] = "no-store"
            response.headers["Referrer-Policy"] = "no-referrer"
            return response

        @app.get("/", include_in_schema=False)
        async def index():
            return RedirectResponse("/local-room")

        @app.get("/local-room", include_in_schema=False)
        async def preview():
            return HTMLResponse(html_path.read_text(encoding="utf-8"))

        uvicorn.run(app, host="127.0.0.1", port=port, access_log=False)


if __name__ == "__main__":
    main()
