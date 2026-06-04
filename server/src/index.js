import express from "express";
import cors from "cors";
import http from "http";
import { Server } from "socket.io";

const app = express();

const DEFAULT_CLIENT_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173"
];
const configuredClientOrigins = (process.env.CLIENT_ORIGIN || "")
  .split(",")
  .map(origin => origin.trim())
  .filter(Boolean);
const allowedClientOrigins = new Set([...DEFAULT_CLIENT_ORIGINS, ...configuredClientOrigins]);
const corsOptions = {
  origin(origin, cb) {
    if (!origin || allowedClientOrigins.has(origin)) return cb(null, true);
    return cb(new Error(`Origin not allowed by CORS: ${origin}`));
  },
  credentials: true
};

app.use(cors(corsOptions));
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, { cors: corsOptions });

/**
 * FlowChat V1 (no persistence)
 * - roomId is a 6-char code for ALL rooms
 * - 2 debaters max (host + guest), unlimited observers if enabled
 * - 10s countdown after guest joins; guest goes first
 * - Tree-only nodes: +child creates a new node under parent (auto layout on client)
 * - Nodes are editable ONLY during the author's current turn, and ONLY if created during that same turn
 * - No reactions, no spectator chat (removed)
 */

const rooms = new Map();
const ALPHANUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const nowMs = () => Date.now();

function randomCode(len = 6) {
  let s = "";
  for (let i = 0; i < len; i++) s += ALPHANUM[Math.floor(Math.random() * ALPHANUM.length)];
  return s;
}
function pickUniqueRoomId() {
  for (let tries = 0; tries < 5000; tries++) {
    const id = randomCode(6);
    if (!rooms.has(id)) return id;
  }
  throw new Error("Could not generate unique room id");
}
function sanitizeTags(tags) {
  return (Array.isArray(tags) ? tags : [])
    .map(t => (typeof t === "string" ? t.trim() : ""))
    .filter(Boolean)
    .slice(0, 3);
}

function makeRoom({ title, tags, turnSeconds, observersEnabled, listed }) {
  const roomId = pickUniqueRoomId();
  const createdAt = nowMs();
  const rootNodeId = `n_${Math.random().toString(36).slice(2, 10)}_${createdAt}`;

  return {
    roomId,
    title: String(title || "").trim().slice(0, 20000),
    tags: sanitizeTags(tags),
    turnSeconds: Number.isFinite(turnSeconds) ? Math.max(10, Math.min(60 * 30, turnSeconds)) : 180,
    observersEnabled: !!observersEnabled,
    listed: !!listed,
    status: "waiting", // waiting | in_progress | ended
    createdAt,

    host: null,  // { clientId, username, socketId }
    guest: null, // { clientId, username, socketId }
    viewers: new Map(), // observers

    countdownEndsAt: null, // 10s countdown
    activeTurnClientId: null,
    currentTurnId: null,
    turnEndsAt: null,

    nodes: [
      {
        id: rootNodeId,
        parentId: null,
        authorClientId: null,
        authorRole: "host",
        createdTurnId: "INIT",
        text: String(title || ""),
        createdAt
      }
    ],

    endedReason: null,
    endedAt: null,
    abandonedBy: null,
    abandonTimers: new Map(),

    agreeToDisagreePrompt: null, // { requestedByClientId, yes:Set(clientId) }
    moreTimeRequest: null // { requestId, requestedByClientId, seconds, createdAt, turnId }
  };
}

function isDebater(room, clientId) {
  return room.host?.clientId === clientId || room.guest?.clientId === clientId;
}
function roleOf(room, clientId) {
  if (room.host?.clientId === clientId) return "host";
  if (room.guest?.clientId === clientId) return "guest";
  return "observer";
}
function debaterByClientId(room, clientId) {
  if (room.host?.clientId === clientId) return room.host;
  if (room.guest?.clientId === clientId) return room.guest;
  return null;
}
function opponentOf(room, clientId) {
  if (room.host?.clientId === clientId) return room.guest;
  if (room.guest?.clientId === clientId) return room.host;
  return null;
}

function roomSnapshot(room, clientId) {
  return {
    roomId: room.roomId,
    code: room.roomId,
    title: room.title,
    tags: room.tags,
    turnSeconds: room.turnSeconds,
    observersEnabled: room.observersEnabled,
    listed: room.listed,
    status: room.status,
    createdAt: room.createdAt,

    role: roleOf(room, clientId),
    host: room.host ? { username: room.host.username } : null,
    guest: room.guest ? { username: room.guest.username } : null,
    viewersCount: room.viewers.size,

    countdownEndsAt: room.countdownEndsAt,
    activeTurnClientId: room.activeTurnClientId,
    turnEndsAt: room.turnEndsAt,

    nodes: room.nodes
  };
}

function publicWaitingRooms() {
  const list = [];
  for (const r of rooms.values()) {
    if (r.status === "waiting" && r.listed) {
      list.push({ roomId: r.roomId, title: r.title, tags: r.tags, turnSeconds: r.turnSeconds, status: r.status, createdAt: r.createdAt });
    }
  }
  list.sort((a, b) => b.createdAt - a.createdAt);
  return list;
}
function publicSpectateRooms() {
  const list = [];
  for (const r of rooms.values()) {
    if (r.status === "in_progress" && r.listed && r.observersEnabled) {
      list.push({ roomId: r.roomId, title: r.title, tags: r.tags, turnSeconds: r.turnSeconds, status: r.status, createdAt: r.createdAt, viewersCount: r.viewers.size });
    }
  }
  list.sort((a, b) => b.createdAt - a.createdAt);
  return list;
}
function emitRoomLists() {
  io.emit("rooms:list", { waiting: publicWaitingRooms(), spectate: publicSpectateRooms() });
}

function emitRoomSnapshots(room) {
  const roomSockets = io.sockets.adapter.rooms.get(room.roomId);
  if (!roomSockets) return;
  for (const socketId of roomSockets) {
    const s = io.sockets.sockets.get(socketId);
    const clientId = s?.data?.clientId;
    if (s && clientId) s.emit("room:snapshot", roomSnapshot(room, clientId));
  }
}

function clearAbandonTimer(room, clientId) {
  const t = room.abandonTimers.get(clientId);
  if (t) clearTimeout(t);
  room.abandonTimers.delete(clientId);
}
function scheduleAbandon(room, clientId, username) {
  if (room.status !== "in_progress") return;
  if (!isDebater(room, clientId)) return;
  clearAbandonTimer(room, clientId);

  const t = setTimeout(() => {
    const stillDisconnected =
      (room.host?.clientId === clientId && !room.host?.socketId) ||
      (room.guest?.clientId === clientId && !room.guest?.socketId);

    if (room.status === "in_progress" && stillDisconnected) {
      setEnded(room, "abandoned", { abandonedBy: username || "unknown" });
    }
  }, 2 * 60 * 1000);

  room.abandonTimers.set(clientId, t);
}

function setEnded(room, reason, extra = {}) {
  if (room.status === "ended") return;
  room.status = "ended";
  room.endedReason = reason;
  room.endedAt = nowMs();
  room.activeTurnClientId = null;
  room.currentTurnId = null;
  room.turnEndsAt = null;
  room.countdownEndsAt = null;
  room.agreeToDisagreePrompt = null;
  room.moreTimeRequest = null;
  if (extra.abandonedBy) room.abandonedBy = extra.abandonedBy;
  if (extra.concededBy) room.concededBy = extra.concededBy;
  if (extra.correctUser) room.correctUser = extra.correctUser;

  for (const t of room.abandonTimers.values()) clearTimeout(t);
  room.abandonTimers.clear();

  io.to(room.roomId).emit("room:ended", {
    reason,
    abandonedBy: room.abandonedBy,
    concededBy: room.concededBy,
    correctUser: room.correctUser
  });
  emitRoomSnapshots(room);
  emitRoomLists();
}

function beginTurn(room, clientId) {
  room.activeTurnClientId = clientId;
  room.currentTurnId = `t_${Math.random().toString(36).slice(2, 10)}_${nowMs()}`;
  room.turnEndsAt = nowMs() + room.turnSeconds * 1000;
  room.moreTimeRequest = null;

  io.to(room.roomId).emit("turn:begin", {
    activeTurnClientId: room.activeTurnClientId,
    currentTurnId: room.currentTurnId,
    turnEndsAt: room.turnEndsAt
  });

  emitRoomSnapshots(room);

  const localTurnId = room.currentTurnId;
  scheduleTurnExpiry(room, localTurnId);
}

function scheduleTurnExpiry(room, localTurnId) {
  const delay = Math.max(25, (room.turnEndsAt ?? nowMs()) - nowMs() + 50);
  setTimeout(() => {
    if (room.status !== "in_progress") return;
    if (room.currentTurnId !== localTurnId) return;
    if (room.turnEndsAt && room.turnEndsAt > nowMs()) {
      scheduleTurnExpiry(room, localTurnId);
      return;
    }
    passTurn(room, "timeout");
  }, delay);
}

function passTurn(room, why = "manual") {
  if (room.status !== "in_progress") return;
  const current = room.activeTurnClientId;
  if (!current) return;

  const next =
    room.host?.clientId === current ? room.guest?.clientId :
    room.guest?.clientId === current ? room.host?.clientId :
    null;
  if (!next) return;

  room.moreTimeRequest = null;
  io.to(room.roomId).emit("turn:passed", { from: current, to: next, why });
  beginTurn(room, next);
}

function startCountdown(room) {
  room.countdownEndsAt = nowMs() + 10_000;
  io.to(room.roomId).emit("turn:countdown", { countdownEndsAt: room.countdownEndsAt });
  emitRoomSnapshots(room);
  emitRoomLists();

  setTimeout(() => {
    if (room.status !== "waiting") return;
    if (!room.guest) {
      room.countdownEndsAt = null;
      io.to(room.roomId).emit("turn:countdown", { countdownEndsAt: null });
      emitRoomSnapshots(room);
      emitRoomLists();
      return;
    }

    room.status = "in_progress";
    room.countdownEndsAt = null;
    io.to(room.roomId).emit("room:status", { status: room.status });

    beginTurn(room, room.guest.clientId); // guest first
    emitRoomLists();
  }, 10_000);
}

io.on("connection", (socket) => {
  socket.on("rooms:list_request", () => {
    socket.emit("rooms:list", { waiting: publicWaitingRooms(), spectate: publicSpectateRooms() });
  });

  socket.on("room:create", (payload, cb) => {
    try {
      const { clientId, username, title, tags, turnSeconds, observersEnabled, listed } = payload || {};
      const u = String(username || "").trim().slice(0, 24);
      if (!clientId || !u) return cb?.({ ok: false, error: "Missing username/clientId" });

      const room = makeRoom({ title, tags, turnSeconds, observersEnabled, listed });
      room.host = { clientId, username: u, socketId: socket.id };
      room.nodes[0].authorClientId = clientId;

      rooms.set(room.roomId, room);

      socket.data.clientId = clientId;
      socket.data.username = u;
      socket.data.roomId = room.roomId;

      socket.join(room.roomId);

      cb?.({ ok: true, roomId: room.roomId });
      socket.emit("room:snapshot", roomSnapshot(room, clientId));
      emitRoomLists();
    } catch (e) {
      cb?.({ ok: false, error: String(e?.message || e) });
    }
  });

  socket.on("room:join", (payload, cb) => {
    const { roomId, clientId, username, mode } = payload || {};
    const id = String(roomId || "").trim().toUpperCase();
    const room = rooms.get(id);
    if (!room) return cb?.({ ok: false, error: "Room not found" });

    const u = String(username || "").trim().slice(0, 24);
    if (!clientId || !u) return cb?.({ ok: false, error: "Missing username/clientId" });
    if (room.status === "ended") return cb?.({ ok: false, error: "Room ended" });

    socket.data.clientId = clientId;
    socket.data.username = u;
    socket.data.roomId = room.roomId;
    socket.join(room.roomId);

    // Rejoin host/guest
    if (room.host?.clientId === clientId) {
      room.host.socketId = socket.id;
      clearAbandonTimer(room, clientId);
      cb?.({ ok: true, role: "host", roomId: room.roomId });
      socket.emit("room:snapshot", roomSnapshot(room, clientId));
      emitRoomSnapshots(room);
      emitRoomLists();
      return;
    }
    if (room.guest?.clientId === clientId) {
      room.guest.socketId = socket.id;
      clearAbandonTimer(room, clientId);
      cb?.({ ok: true, role: "guest", roomId: room.roomId });
      socket.emit("room:snapshot", roomSnapshot(room, clientId));
      emitRoomSnapshots(room);
      emitRoomLists();
      return;
    }

    const wantsDebater = mode === "debater";
    if (wantsDebater) {
      if (room.guest) return cb?.({ ok: false, error: "Guest slot already taken" });
      room.guest = { clientId, username: u, socketId: socket.id };
      cb?.({ ok: true, role: "guest", roomId: room.roomId });
      socket.emit("room:snapshot", roomSnapshot(room, clientId));

      if (room.status === "waiting") startCountdown(room);
      emitRoomSnapshots(room);
      emitRoomLists();
      return;
    }

    // Observer
    if (!room.observersEnabled) return cb?.({ ok: false, error: "Observers not allowed" });
    room.viewers.set(clientId, { clientId, username: u, socketId: socket.id });
    cb?.({ ok: true, role: "observer", roomId: room.roomId });
    socket.emit("room:snapshot", roomSnapshot(room, clientId));
    io.to(room.roomId).emit("room:viewers", { viewersCount: room.viewers.size });
    emitRoomSnapshots(room);
    emitRoomLists();
  });

  socket.on("room:leave", (payload) => {
    const { roomId, clientId } = payload || {};
    const room = rooms.get(String(roomId || "").toUpperCase());
    if (!room) return;

    if (room.viewers.has(clientId)) {
      room.viewers.delete(clientId);
      io.to(room.roomId).emit("room:viewers", { viewersCount: room.viewers.size });
      emitRoomLists();
      emitRoomSnapshots(room);
    }

    if (room.host?.clientId === clientId) {
      room.host.socketId = null;
      scheduleAbandon(room, clientId, room.host.username);
      emitRoomSnapshots(room);
    }
    if (room.guest?.clientId === clientId) {
      room.guest.socketId = null;
      scheduleAbandon(room, clientId, room.guest.username);
      emitRoomSnapshots(room);
    }
  });

  socket.on("turn:pass", (payload) => {
    const { roomId, clientId } = payload || {};
    const room = rooms.get(String(roomId || "").toUpperCase());
    if (!room || room.status !== "in_progress") return;
    if (room.activeTurnClientId !== clientId) return;
    passTurn(room, "manual");
  });

  socket.on("turn:request_more_time", (payload, cb) => {
    const { roomId, clientId, seconds } = payload || {};
    const room = rooms.get(String(roomId || "").toUpperCase());
    if (!room || room.status !== "in_progress") return cb?.({ ok: false, error: "Room not in progress" });
    if (room.activeTurnClientId !== clientId) return cb?.({ ok: false, error: "You can only ask on your turn" });

    const requester = debaterByClientId(room, clientId);
    const opponent = opponentOf(room, clientId);
    if (!requester || !opponent) return cb?.({ ok: false, error: "Opponent is not available" });
    const requestedSeconds = Math.max(10, Math.min(10 * 60, Math.round(Number(seconds) || 0)));
    const requestId = `mt_${Math.random().toString(36).slice(2, 10)}_${nowMs()}`;
    room.moreTimeRequest = {
      requestId,
      requestedByClientId: clientId,
      seconds: requestedSeconds,
      createdAt: nowMs(),
      turnId: room.currentTurnId
    };

    io.to(room.roomId).emit("turn:more_time_request", {
      requestId,
      roomId: room.roomId,
      targetClientId: opponent.clientId,
      requestedByClientId: clientId,
      requestedByUsername: requester.username,
      seconds: requestedSeconds
    });

    cb?.({ ok: true, requestId });
  });

  socket.on("turn:respond_more_time", (payload, cb) => {
    const { roomId, clientId, requestId, accept } = payload || {};
    const room = rooms.get(String(roomId || "").toUpperCase());
    if (!room || room.status !== "in_progress") return cb?.({ ok: false, error: "Room not in progress" });
    if (!isDebater(room, clientId)) return cb?.({ ok: false, error: "Only debaters can respond" });

    const req = room.moreTimeRequest;
    if (!req || req.requestId !== requestId) return cb?.({ ok: false, error: "Request expired" });
    if (req.turnId !== room.currentTurnId || req.requestedByClientId !== room.activeTurnClientId) {
      room.moreTimeRequest = null;
      return cb?.({ ok: false, error: "Request expired" });
    }

    const opponent = opponentOf(room, req.requestedByClientId);
    if (!opponent || opponent.clientId !== clientId) return cb?.({ ok: false, error: "Only the opponent can respond" });

    const requester = debaterByClientId(room, req.requestedByClientId);
    room.moreTimeRequest = null;

    if (accept) {
      room.turnEndsAt = Math.max(room.turnEndsAt ?? nowMs(), nowMs()) + req.seconds * 1000;
      io.to(room.roomId).emit("turn:time_extended", {
        requestId,
        requestedByClientId: req.requestedByClientId,
        acceptedByClientId: clientId,
        seconds: req.seconds,
        turnEndsAt: room.turnEndsAt
      });
      emitRoomSnapshots(room);
    } else if (requester?.socketId) {
      io.to(requester.socketId).emit("turn:more_time_denied", {
        requestId,
        deniedByClientId: clientId,
        seconds: req.seconds
      });
    }

    cb?.({ ok: true });
  });

  socket.on("node:add_child", (payload, cb) => {
    const { roomId, clientId, parentId, text } = payload || {};
    const room = rooms.get(String(roomId || "").toUpperCase());
    if (!room || room.status !== "in_progress") return cb?.({ ok: false, error: "Room not in progress" });
    if (room.activeTurnClientId !== clientId) return cb?.({ ok: false, error: "Not your turn" });

    const parent = room.nodes.find(n => n.id === parentId);
    if (!parent) return cb?.({ ok: false, error: "Parent not found" });

    const role = roleOf(room, clientId);
    if (role !== "host" && role !== "guest") return cb?.({ ok: false, error: "Observers cannot add nodes" });

    const node = {
      id: `n_${Math.random().toString(36).slice(2, 10)}_${nowMs()}`,
      parentId,
      authorClientId: clientId,
      authorRole: role,
      createdTurnId: room.currentTurnId || "UNKNOWN",
      text: String(text ?? "").slice(0, 20000),
      createdAt: nowMs()
    };

    room.nodes.push(node);
    io.to(room.roomId).emit("node:added", node);
    emitRoomSnapshots(room);
    cb?.({ ok: true, nodeId: node.id });
  });

  socket.on("node:update", (payload, cb) => {
    const { roomId, clientId, nodeId, text } = payload || {};
    const room = rooms.get(String(roomId || "").toUpperCase());
    if (!room || room.status !== "in_progress") return cb?.({ ok: false, error: "Room not in progress" });
    if (room.activeTurnClientId !== clientId) return cb?.({ ok: false, error: "Not your turn" });

    const node = room.nodes.find(n => n.id === nodeId);
    if (!node) return cb?.({ ok: false, error: "Node not found" });

    if (node.authorClientId !== clientId) return cb?.({ ok: false, error: "Not your node" });
    if (!room.currentTurnId || node.createdTurnId !== room.currentTurnId) return cb?.({ ok: false, error: "Node locked" });

    node.text = String(text ?? "").slice(0, 20000);
    io.to(room.roomId).emit("node:updated", { nodeId: node.id, text: node.text });
    emitRoomSnapshots(room);
    cb?.({ ok: true });
  });

  socket.on("room:end_correctness", (payload) => {
    const { roomId, clientId } = payload || {};
    const room = rooms.get(String(roomId || "").toUpperCase());
    if (!room || room.status !== "in_progress") return;
    if (!isDebater(room, clientId)) return;
    const conceder = debaterByClientId(room, clientId);
    const correctDebater = opponentOf(room, clientId);
    setEnded(room, "correctness", {
      concededBy: conceder?.username || "A debater",
      correctUser: correctDebater?.username || "the other debater"
    });
  });

  socket.on("room:request_agree_to_disagree", (payload) => {
    const { roomId, clientId } = payload || {};
    const room = rooms.get(String(roomId || "").toUpperCase());
    if (!room || room.status !== "in_progress") return;
    if (!isDebater(room, clientId)) return;

    room.agreeToDisagreePrompt = { requestedByClientId: clientId, yes: new Set([clientId]) };
    io.to(room.roomId).emit("room:agree_prompt", { requestedByClientId: clientId });
    emitRoomSnapshots(room);
  });

  socket.on("room:respond_agree_to_disagree", (payload) => {
    const { roomId, clientId, yes } = payload || {};
    const room = rooms.get(String(roomId || "").toUpperCase());
    if (!room || room.status !== "in_progress") return;
    if (!isDebater(room, clientId)) return;
    if (!room.agreeToDisagreePrompt) return;

    if (yes) room.agreeToDisagreePrompt.yes.add(clientId);
    else room.agreeToDisagreePrompt.yes.delete(clientId);

    const hostId = room.host?.clientId;
    const guestId = room.guest?.clientId;

    const bothYes = hostId && guestId &&
      room.agreeToDisagreePrompt.yes.has(hostId) &&
      room.agreeToDisagreePrompt.yes.has(guestId);

    io.to(room.roomId).emit("room:agree_state", {
      yesHost: hostId ? room.agreeToDisagreePrompt.yes.has(hostId) : false,
      yesGuest: guestId ? room.agreeToDisagreePrompt.yes.has(guestId) : false
    });

    emitRoomSnapshots(room);
    if (bothYes) setEnded(room, "agree_to_disagree");
  });

  socket.on("disconnect", () => {
    const rid = socket.data?.roomId;
    if (rid && rooms.has(rid)) {
      const room = rooms.get(rid);

      if (room.host?.socketId === socket.id) {
        room.host.socketId = null;
        scheduleAbandon(room, room.host.clientId, room.host.username);
      }
      if (room.guest?.socketId === socket.id) {
        room.guest.socketId = null;
        scheduleAbandon(room, room.guest.clientId, room.guest.username);
      }

      for (const [cid, v] of room.viewers.entries()) {
        if (v.socketId === socket.id) {
          room.viewers.delete(cid);
          io.to(room.roomId).emit("room:viewers", { viewersCount: room.viewers.size });
          emitRoomLists();
        }
      }

      emitRoomSnapshots(room);
      return;
    }

    for (const room of rooms.values()) {
      if (room.host?.socketId === socket.id) {
        room.host.socketId = null;
        scheduleAbandon(room, room.host.clientId, room.host.username);
        emitRoomSnapshots(room);
      }
      if (room.guest?.socketId === socket.id) {
        room.guest.socketId = null;
        scheduleAbandon(room, room.guest.clientId, room.guest.username);
        emitRoomSnapshots(room);
      }
      for (const [cid, v] of room.viewers.entries()) {
        if (v.socketId === socket.id) {
          room.viewers.delete(cid);
          io.to(room.roomId).emit("room:viewers", { viewersCount: room.viewers.size });
          emitRoomLists();
          emitRoomSnapshots(room);
        }
      }
    }
  });
});

app.get("/health", (req, res) => res.json({ ok: true }));

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => console.log(`FlowChat server listening on http://localhost:${PORT}`));
