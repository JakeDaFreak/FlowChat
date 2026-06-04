import React, { useMemo, useState } from "react";
import { socket } from "./socket";

type Props = {
  clientId: string;
  username: string | null;
  requireUsername: (next: (resolvedUsername: string) => void) => void;
  rooms: { waiting: any[]; spectate: any[] };
  onNavigateRoom: (roomId: string) => void;
};

export default function Home(props: Props) {
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [turnSeconds, setTurnSeconds] = useState(180);
  const [observersEnabled, setObserversEnabled] = useState(true);
  const [listed, setListed] = useState(true);

  const [joinCode, setJoinCode] = useState("");
  const [search, setSearch] = useState("");

  const parsedTags = useMemo(() => tags.split(",").map(t => t.trim()).filter(Boolean).slice(0, 3), [tags]);

  const q = search.trim().toLowerCase();
  const matchRoom = (r: any) => {
    if (!q) return true;
    const hay = [String(r.roomId || ""), String(r.title || ""), ...(Array.isArray(r.tags) ? r.tags : [])].join(" ").toLowerCase();
    return hay.includes(q);
  };

  const waitingFiltered = props.rooms.waiting.filter(matchRoom);
  const spectateFiltered = props.rooms.spectate.filter(matchRoom);

  function createRoom() {
    props.requireUsername((resolvedUsername) => {
      socket.emit("room:create", {
        clientId: props.clientId,
        username: resolvedUsername,
        title,
        tags: parsedTags,
        turnSeconds,
        observersEnabled,
        listed
      }, (res: any) => {
        if (!res?.ok) { alert(res?.error || "Create failed"); return; }
        props.onNavigateRoom(res.roomId);
      });
    });
  }

  function openByCode() {
    const code = joinCode.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) { alert("Enter a 6-character room code."); return; }
    props.requireUsername(() => props.onNavigateRoom(code));
  }

  return (
    <main className="homeMain">
      <section className="homeGrid">
        <div className="homePanel">
          <div className="panelHeader">
            <h2>Create room</h2>
          </div>

          <div className="panelBody">
            <label className="field">
              <span>Root claim</span>
              <textarea className="input claimInput" value={title} onChange={e => setTitle(e.target.value)} />
            </label>

            <div className="fieldGrid">
              <label className="field">
                <span>Tags</span>
                <input className="input" placeholder="logic, ethics, science" value={tags} onChange={e => setTags(e.target.value)} />
              </label>

              <label className="field">
                <span>Turn length</span>
                <input className="input" type="number" value={turnSeconds} onChange={e => setTurnSeconds(Number(e.target.value))} />
              </label>
            </div>

            <div className="toggleRow">
              <label className="togglePill">
                <input type="checkbox" checked={observersEnabled} onChange={e => setObserversEnabled(e.target.checked)} />
                Observers allowed
              </label>

              <label className="togglePill">
                <input type="checkbox" checked={listed} onChange={e => setListed(e.target.checked)} />
                Public listing
              </label>
            </div>

            <button className="btn primary wide" onClick={createRoom}>Create room</button>
          </div>
        </div>

        <div className="homePanel">
          <div className="panelHeader">
            <h2>Join or browse</h2>
          </div>

          <div className="panelBody">
            <div className="joinStrip">
              <input className="input codeInput" placeholder="ABC123" value={joinCode} onChange={e => setJoinCode(e.target.value)} />
              <button className="btn primary" onClick={openByCode}>Open</button>
            </div>

            <label className="field">
              <span>Search rooms</span>
              <div className="searchRow">
                <input className="input" placeholder="Title, tag, or code" value={search} onChange={e => setSearch(e.target.value)} />
                <button className="btn" onClick={() => setSearch("")}>Clear</button>
              </div>
            </label>

            <div className="roomListBlock">
              <div className="listTitle">Waiting to start</div>
              {waitingFiltered.length === 0 && <div className="emptyState">No rooms listed.</div>}
              {waitingFiltered.map((r: any) => (
                <div key={r.roomId} className="roomListItem">
                  <span className="listMeta">
                    <span className="roomStatus waiting" />
                    <b>{String(r.title || "Untitled room").slice(0, 80)}</b>
                    <span>{r.roomId}</span>
                    <span>{Math.round(r.turnSeconds / 60)}m</span>
                  </span>
                  <span className="listActions">
                    {r.tags?.map((t: string) => <span key={t} className="tag">{t}</span>)}
                    <button className="btn" onClick={() => props.onNavigateRoom(r.roomId)}>Open</button>
                  </span>
                </div>
              ))}
            </div>

            <div className="roomListBlock">
              <div className="listTitle">In progress</div>
              {spectateFiltered.length === 0 && <div className="emptyState">No live rooms listed.</div>}
              {spectateFiltered.map((r: any) => (
                <div key={r.roomId} className="roomListItem">
                  <span className="listMeta">
                    <span className="roomStatus live" />
                    <b>{String(r.title || "Untitled room").slice(0, 80)}</b>
                    <span>{r.roomId}</span>
                    <span>{r.viewersCount ?? 0} viewing</span>
                  </span>
                  <span className="listActions">
                    {r.tags?.map((t: string) => <span key={t} className="tag">{t}</span>)}
                    <button className="btn" onClick={() => props.onNavigateRoom(r.roomId)}>Spectate</button>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
