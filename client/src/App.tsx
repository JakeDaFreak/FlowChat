import React, { useEffect, useMemo, useState } from "react";
import { socket } from "./socket";
import { getOrCreateClientId, getUsername, setUsername } from "./storage";
import type { RoomSnapshot } from "./types";
import Home from "./Home";
import Room from "./Room";
import logoWhite from "./assets/Flowchat_Logo_White.png";

type RoomsList = { waiting: any[]; spectate: any[] };

export default function App() {
  const clientId = useMemo(() => getOrCreateClientId(), []);
  const [username, setU] = useState<string | null>(getUsername());
  const [route, setRoute] = useState<{ page: "home" } | { page: "room"; roomId: string }>({ page: "home" });

  const [rooms, setRooms] = useState<RoomsList>({ waiting: [], spectate: [] });
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [connected, setConnected] = useState(socket.connected);

  useEffect(() => {
    const onList = (data: RoomsList) => setRooms(data);
    const onSnap = (snap: RoomSnapshot) => setSnapshot(snap);
    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    const onConnectError = () => setConnected(false);

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("connect_error", onConnectError);
    socket.on("rooms:list", onList);
    socket.on("room:snapshot", onSnap);

    socket.emit("rooms:list_request");

    const syncRoute = () => {
      const h = window.location.hash || "#/";
      const m = h.match(/^#\/room\/([A-Z0-9]{6})$/);
      if (m) setRoute({ page: "room", roomId: m[1] });
      else setRoute({ page: "home" });
    };
    syncRoute();
    window.addEventListener("hashchange", syncRoute);

    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("connect_error", onConnectError);
      socket.off("rooms:list", onList);
      socket.off("room:snapshot", onSnap);
      window.removeEventListener("hashchange", syncRoute);
    };
  }, []);

  function requireUsername(next: (resolvedUsername: string) => void) {
    if (username && username.trim()) { next(username.trim()); return; }
    const u = prompt("Choose a username (V1):") || "";
    const cleaned = u.trim().slice(0, 24);
    if (!cleaned) return;
    setUsername(cleaned);
    setU(cleaned);
    next(cleaned);
  }

  function goRoom(roomId: string) {
    window.location.hash = `#/room/${roomId}`;
  }

  const isHome = route.page === "home";

  return (
    <div className={isHome ? "appShell homeShell" : "appShell roomShell"}>
      {isHome && (
        <header className="brandBar">
          <div className="brandInner">
            <button className="brandMark" onClick={() => { window.location.hash = "#/"; }}>
              <img src={logoWhite} alt="Flowchat" />
            </button>

            <div className="topControls">
              <span className={connected ? "statusBadge connected" : "statusBadge offline"}>
                <span className="statusDot" />
                {connected ? "Connected" : "Offline"}
              </span>
              <span className="userBadge">User: <b>{username ?? "-"}</b></span>
              <button className="btn" onClick={() => {
                const u = prompt("Change username:") || "";
                const cleaned = u.trim().slice(0, 24);
                if (!cleaned) return;
                setUsername(cleaned);
                setU(cleaned);
              }}>Change username</button>
              <button className="btn" onClick={() => socket.emit("rooms:list_request")}>Refresh</button>
            </div>
          </div>
        </header>
      )}

      {route.page === "home" && (
        <Home clientId={clientId} username={username} requireUsername={requireUsername} rooms={rooms} onNavigateRoom={goRoom} />
      )}

      {route.page === "room" && (
        <Room clientId={clientId} username={username} requireUsername={requireUsername} roomId={route.roomId} snapshot={snapshot} onLeave={() => {
          window.location.hash = "#/";
          setSnapshot(null);
        }} />
      )}
    </div>
  );
}
