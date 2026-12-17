import React, { useCallback, useEffect, useRef, useState } from "react";

type Identity = {
  display_name: string;
  principal_id: string;
  csrf_token: string;
};
type Listing = { id: string; name: string; role: string };
type Member = {
  principal_id: string;
  display_name: string;
  role: string;
  is_host: boolean;
};
type Snapshot = { room: { id: string; name: string }; memberships: Member[] };
type RoomEvent = {
  seq: number;
  event_type: string;
  actor_principal_id: string | null;
};

class RequestFailure extends Error {
  constructor(readonly status: number) {
    super("Room request failed");
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch("/api/v1" + path, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: init.body ? { "Content-Type": "application/json" } : undefined,
  });
  if (!response.ok) throw new RequestFailure(response.status);
  return response.status === 204 ? (undefined as T) : response.json();
}
const post = (body: object): RequestInit => ({
  method: "POST",
  body: JSON.stringify(body),
});
const pathFor = (id: string) => "/rooms/" + encodeURIComponent(id);
const knownEvent: Record<string, string> = {
  "room.created": "Room created",
  "membership.joined": "Member joined",
  "driver.transferred": "Driver changed",
};
function errorText(error: unknown) {
  if (error instanceof RequestFailure && error.status === 401)
    return "Session expired. Sign out and start a new preview session.";
  if (error instanceof RequestFailure && [403, 404].includes(error.status))
    return "That invite or room is unavailable for this session.";
  return "Local server unavailable. Check that the preview process is still running.";
}

function RoomDesk({ id, me }: { id: string; me: Identity }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [events, setEvents] = useState<RoomEvent[]>([]);
  const [state, setState] = useState("Connecting");
  const [paused, setPaused] = useState(false);
  const [retry, setRetry] = useState(0);
  const [invite, setInvite] = useState("");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [help, setHelp] = useState("");
  const cursor = useRef(0);

  useEffect(() => {
    if (paused) return;
    let cancelled = false;
    let socket: WebSocket | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let loaded = false;
    let refreshPending = false;
    let refreshing = false;
    const abort = new AbortController();
    const refresh = async () => {
      refreshPending = true;
      if (refreshing) return;
      refreshing = true;
      try {
        while (refreshPending && !cancelled) {
          refreshPending = false;
          const data = await call<Snapshot>(pathFor(id) + "/snapshot", {
            signal: abort.signal,
          });
          if (!cancelled) setSnapshot(data);
        }
      } catch (error) {
        if (!cancelled) {
          setState(errorText(error));
          if (
            error instanceof RequestFailure &&
            [401, 403, 404].includes(error.status)
          ) {
            setSnapshot(null);
            setEvents([]);
            setInvite("");
          }
        }
      } finally {
        refreshing = false;
      }
    };

    async function connect() {
      try {
        const data = await call<Snapshot>(pathFor(id) + "/snapshot", {
          signal: abort.signal,
        });
        if (cancelled) return;
        setSnapshot(data);
        const scheme = location.protocol === "https:" ? "wss:" : "ws:";
        socket = new WebSocket(
          scheme +
            "//" +
            location.host +
            "/ws/v1" +
            pathFor(id) +
            "?after_seq=" +
            cursor.current,
        );
        timeout = setTimeout(() => {
          if (!loaded) socket?.close();
        }, 8000);
        socket.onmessage = ({ data: raw }) => {
          if (cancelled) return;
          let item: Partial<RoomEvent> & { type?: string };
          try {
            item = JSON.parse(raw);
          } catch {
            return;
          }
          if (item.type === "recovery.required") {
            cursor.current = 0;
            setEvents([]);
            setState("Room history reset. Reconnect to reload.");
            loaded = false;
            return;
          }
          if (item.type === "connection.ready") {
            loaded = true;
            clearTimeout(timeout);
            setState("Connected");
            void refresh();
            return;
          }
          if (
            item.type === "event" &&
            Number.isSafeInteger(item.seq) &&
            item.seq! > cursor.current &&
            typeof item.event_type === "string"
          ) {
            cursor.current = item.seq!;
            setEvents((old) => [
              ...old.slice(-39),
              {
                seq: item.seq!,
                event_type: item.event_type!,
                actor_principal_id:
                  typeof item.actor_principal_id === "string"
                    ? item.actor_principal_id
                    : null,
              },
            ]);
            if (loaded) void refresh();
          }
        };
        socket.onclose = (event) => {
          if (cancelled) return;
          clearTimeout(timeout);
          if (event.code === 4409) return;
          if ([4401, 4404].includes(event.code)) {
            setSnapshot(null);
            setEvents([]);
            setInvite("");
            setState("Room access ended.");
          } else setState("Disconnected · reconnect to catch up");
        };
      } catch (error) {
        if (!cancelled) {
          setState(errorText(error));
          if (
            error instanceof RequestFailure &&
            [401, 403, 404].includes(error.status)
          ) {
            setSnapshot(null);
            setEvents([]);
            setInvite("");
          }
        }
      }
    }
    void connect();
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      abort.abort();
      socket?.close();
    };
  }, [id, paused, retry]);

  const isHost = snapshot?.memberships.some(
    (member) => member.principal_id === me.principal_id && member.is_host,
  );
  return (
    <section className="local-room__panel" aria-label="Selected room">
      <header className="local-room__bar">
        <h2>{snapshot?.room.name ?? "Room preview"}</h2>
        <p className="local-room__status" role="status">
          {state}
        </p>
      </header>
      {snapshot && (
        <>
          <div className="local-room__actions">
            {!paused && state === "Connected" ? (
              <button
                type="button"
                onClick={() => {
                  setPaused(true);
                  setState("Updates paused");
                }}
              >
                Pause updates
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setState("Connecting");
                  setPaused(false);
                  setRetry((n) => n + 1);
                }}
              >
                Reconnect
              </button>
            )}
            {isHost && (
              <button
                type="button"
                disabled={inviteBusy}
                onClick={async () => {
                  setHelp("");
                  setInviteBusy(true);
                  try {
                    const result = await call<{ token: string }>(
                      pathFor(id) + "/invites",
                      post({ expires_in_seconds: 1800 }),
                    );
                    setInvite(result.token);
                    setHelp(
                      "Single-use invite, valid for 30 minutes. Paste it into a second browser’s preview.",
                    );
                  } catch (error) {
                    setHelp(errorText(error));
                  } finally {
                    setInviteBusy(false);
                  }
                }}
              >
                Create invite
              </button>
            )}
          </div>
          {invite && (
            <label className="local-room__label">
              New invite code
              <input
                readOnly
                value={invite}
                onFocus={(event) => event.currentTarget.select()}
                spellCheck={false}
              />
            </label>
          )}
          {help && (
            <p className="local-room__hint" role="status">
              {help}
            </p>
          )}
          <div className="local-room__split">
            <section>
              <h3>Room members</h3>
              <ul className="local-room__list">
                {snapshot.memberships.map((member) => (
                  <li key={member.principal_id}>
                    <strong>{member.display_name}</strong>
                    <span>{member.is_host ? "Host" : member.role}</span>
                  </li>
                ))}
              </ul>
            </section>
            <section>
              <h3>Room activity</h3>
              {!events.length && (
                <p className="local-room__hint">No events received yet.</p>
              )}
              <ol className="local-room__list" aria-label="Room event feed">
                {events.map((event) => (
                  <li key={event.seq}>
                    <strong>
                      #{event.seq} ·{" "}
                      {knownEvent[event.event_type] ?? event.event_type}
                    </strong>
                    <span>
                      {snapshot.memberships.find(
                        (member) =>
                          member.principal_id === event.actor_principal_id,
                      )?.display_name ?? "Room event"}
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        </>
      )}
      {!snapshot && state !== "Connecting" && (
        <button
          type="button"
          onClick={() => {
            setState("Connecting");
            setRetry((n) => n + 1);
          }}
        >
          Retry room
        </button>
      )}
    </section>
  );
}

export default function LocalRoomPreview() {
  const [me, setMe] = useState<Identity | null>(null);
  const [checking, setChecking] = useState(true);
  const [rooms, setRooms] = useState<Listing[]>([]);
  const [selection, setSelection] = useState(
    () => new URLSearchParams(location.search).get("room") ?? "",
  );
  const [visit, setVisit] = useState(0);
  const [name, setName] = useState("");
  const [room, setRoom] = useState("");
  const [invite, setInvite] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const roomList = useCallback(async () => {
    const data = await call<{ items: Listing[] }>("/rooms");
    setRooms(data.items);
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    call<Identity>("/sessions/current", { signal: abort.signal })
      .then((current) => {
        setMe(current);
        return roomList();
      })
      .catch((error) => {
        if (
          !abort.signal.aborted &&
          !(error instanceof RequestFailure && error.status === 401)
        )
          setNotice(errorText(error));
      })
      .finally(() => {
        if (!abort.signal.aborted) setChecking(false);
      });
    return () => abort.abort();
  }, [roomList]);

  function select(id: string) {
    const url = new URL(location.href);
    if (id) url.searchParams.set("room", id);
    else url.searchParams.delete("room");
    history.replaceState(null, "", url);
    setSelection(id);
    setVisit((version) => version + 1);
  }

  async function perform(work: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    try {
      await work();
    } catch (error) {
      setNotice(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="local-room">
      <header>
        <p className="local-room__eyebrow">TOLTI / loopback rehearsal</p>
        <h1>Local room preview</h1>
        <p className="local-room__hint">
          Real sessions, room membership and replay in two browser profiles. Use
          made-up names. No AI calls, shared documents or online accounts. Data
          is erased when the local server stops.
        </p>
      </header>
      {notice && (
        <p role="alert" className="local-room__status">
          {notice}
        </p>
      )}
      {checking ? (
        <p role="status">Checking local session…</p>
      ) : !me ? (
        <form
          className="local-room__panel"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim()) return;
            void perform(async () => {
              const created = await call<Identity>(
                "/sessions",
                post({ display_name: name.trim() }),
              );
              setMe(created);
              await roomList();
            });
          }}
        >
          <label className="local-room__label">
            Fictional display name
            <input
              required
              maxLength={50}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <button disabled={busy || !name.trim()}>Start local session</button>
        </form>
      ) : (
        <>
          <section className="local-room__panel" aria-label="Local rooms">
            <header className="local-room__bar">
              <h2>Rooms for {me.display_name}</h2>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    try {
                      await call(
                        "/sessions/current?csrf_token=" +
                          encodeURIComponent(me.csrf_token),
                        { method: "DELETE" },
                      );
                    } catch (error) {
                      if (
                        !(
                          error instanceof RequestFailure &&
                          error.status === 401
                        )
                      )
                        throw error;
                    }
                    select("");
                    setMe(null);
                    setRooms([]);
                    setName("");
                    setInvite("");
                    setRoom("");
                  })
                }
              >
                End local session
              </button>
            </header>
            <div className="local-room__split">
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!room.trim()) return;
                  void perform(async () => {
                    const created = await call<Listing>(
                      "/rooms",
                      post({ name: room.trim() }),
                    );
                    setRoom("");
                    select(created.id);
                    await roomList();
                  });
                }}
              >
                <label className="local-room__label">
                  New room name
                  <input
                    required
                    maxLength={80}
                    value={room}
                    onChange={(event) => setRoom(event.target.value)}
                  />
                </label>
                <button disabled={busy || !room.trim()}>Create room</button>
              </form>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!/^[a-fA-F0-9]{64}$/.test(invite.trim())) return;
                  void perform(async () => {
                    const joined = await call<{ room_id: string }>(
                      "/rooms/join",
                      post({ invite_token: invite.trim() }),
                    );
                    setInvite("");
                    select(joined.room_id);
                    await roomList();
                  });
                }}
              >
                <label className="local-room__label">
                  Invite code
                  <input
                    required
                    maxLength={64}
                    autoComplete="off"
                    spellCheck={false}
                    value={invite}
                    onChange={(event) => setInvite(event.target.value)}
                  />
                </label>
                <button
                  disabled={busy || !/^[a-fA-F0-9]{64}$/.test(invite.trim())}
                >
                  Join room
                </button>
              </form>
            </div>
            {rooms.length > 0 && (
              <ul className="local-room__list" aria-label="Joined rooms">
                {rooms.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-pressed={item.id === selection}
                      onClick={() => select(item.id)}
                    >
                      {item.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {selection && (
            <RoomDesk key={selection + ":" + visit} id={selection} me={me} />
          )}
        </>
      )}
    </main>
  );
}
