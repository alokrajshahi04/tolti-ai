# TOLTI AI

Local app / Modal cloud inference

## Install

```bash
# backend
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
cp ../.env.example .env
uvicorn app.main:app --reload --port 8000

# frontend
cd frontend
npm install
npm run dev
```

## Rehearse a real room locally (no provider or keys)

Install the backend and frontend dependencies above, then build the client with
`npm run build` in `frontend/`. In `backend/`, activate the backend environment
and run `python -m app.local_preview`. Open **http://127.0.0.1:5173** in one browser
profile, and the same address in a separate private/browser profile on that
computer. Create fictional local sessions in both. From the host, create a room
and a single-use invite. Paste the invite in the second browser. You can pause the
host’s updates before joining, then reconnect to verify missed events replay.
Membership is not an online-presence indicator.

This loopback-only launcher uses a fresh temporary SQLite database, exposes only
session and room routes, and does not call a model. Data disappears when the
launcher shuts down. It is separate from the original simulated concept UI; it
doesn’t connect that UI’s documents, chat, code or agent actions. Do not deploy the
rehearsal launcher or provide real names or evidence.

Run `npm run test:local-room` in `frontend/` after building for the two-browser
isolated Chromium check. Set `TOLTI_PREVIEW_PYTHON` to the backend Python path if
it’s not `python3`, and `CHROMIUM_PATH` for a local Chromium binary if needed.

## Scripts

```bash
# backend (run from backend/)
uvicorn app.main:app --reload --port 8000
pytest tests/
ruff check app tests

# frontend (run from frontend/)
npm run dev
npm run build
npm run preview
npm run typecheck
npm run lint
npm run format
npm run test
```

## Structure

```
backend/          FastAPI app, schemas, services, repositories
frontend/         React/TypeScript, esbuild bundle
infra/modal/      Modal deployment dependencies (separate from local app)
data/             Local SQLite DB and uploads (git-ignored)
docs/             PRD, architecture, contracts, decisions
scripts/          Project-level helper scripts
```

## Notes

- Frontend builds to a single self-contained `dist/index.html`.
- Modal deployment dependencies are isolated in `infra/modal/`.
- `.env.example` contains dummy names only. Copy to `.env` and fill real values locally.
- Backend health: `GET /api/v1/health/live` and `GET /api/v1/health/ready`.
