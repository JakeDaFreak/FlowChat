import React, { useEffect, useMemo, useRef, useState } from "react";
import { socket } from "./socket";
import type { NodeT, RoomSnapshot } from "./types";
import { computeLayout } from "./layout";

type Props = {
  clientId: string;
  username: string | null;
  requireUsername: (next: (resolvedUsername: string) => void) => void;
  roomId: string;
  snapshot: RoomSnapshot | null;
  onLeave: () => void;
};

function fmtMsRemaining(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}

export default function Room(props: Props) {
  const [localSnap, setLocalSnap] = useState<RoomSnapshot | null>(null);
  const snap = props.snapshot?.roomId === props.roomId ? props.snapshot : localSnap;

  const [endedMeta, setEndedMeta] = useState<{
    reason?: string;
    abandonedBy?: string;
    concededBy?: string;
    correctUser?: string;
  } | null>(null);

  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);

  // Draft text for nodes you created this turn (editable)
  const [draftTextByNode, setDraftTextByNode] = useState<Record<string, string>>({});
  const updateTimers = useRef<Record<string, any>>({});

  // View state: pan + zoom
  const [scale, setScale] = useState(0.8);
  const [pan, setPan] = useState({ x: 40, y: 140 });
  const scaleRef = useRef(scale);
  const panRef = useRef(pan);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const worldSizeRef = useRef({ width: 1800, height: 1200 });

  // Pointer (touch) support for pinch zoom
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchStart = useRef<{ dist: number; scale: number; pan: { x: number; y: number }; mid: { x: number; y: number } } | null>(null);

  // agree-to-disagree
  const [agreePrompt, setAgreePrompt] = useState<{ requestedByClientId: string } | null>(null);
  const [agreeState, setAgreeState] = useState<{ yesHost: boolean; yesGuest: boolean } | null>(null);
  const [uiHidden, setUiHidden] = useState(false);
  const [moreTimePrompt, setMoreTimePrompt] = useState<{
    requestId: string;
    requestedByClientId: string;
    requestedByUsername: string;
    seconds: number;
  } | null>(null);
  const [moreTimeModalOpen, setMoreTimeModalOpen] = useState(false);
  const [moreTimeInput, setMoreTimeInput] = useState("1:00");
  const [moreTimeError, setMoreTimeError] = useState<string | null>(null);

  useEffect(() => {
    function onSnap(s: RoomSnapshot) {
      if (s.roomId !== props.roomId) return;
      setLocalSnap(s);
    }
    function onNodeAdded(n: NodeT) {
      setLocalSnap(prev => prev && prev.roomId === props.roomId ? { ...prev, nodes: [...prev.nodes, n] } : prev);
      if (n.authorClientId === props.clientId) {
        setDraftTextByNode(prev => ({ ...prev, [n.id]: n.text ?? "" }));
      }
    }
    function onNodeUpdated(d: any) {
      setLocalSnap(prev => {
        if (!prev || prev.roomId !== props.roomId) return prev;
        return { ...prev, nodes: prev.nodes.map(n => n.id === d.nodeId ? { ...n, text: d.text } : n) };
      });
    }
    function onViewers(v: any) {
      setLocalSnap(prev => prev && prev.roomId === props.roomId ? { ...prev, viewersCount: v.viewersCount ?? prev.viewersCount } : prev);
    }
    function onEnded(data: any) {
      setEndedMeta({
        reason: data.reason,
        abandonedBy: data.abandonedBy,
        concededBy: data.concededBy,
        correctUser: data.correctUser
      });
    }
    function onAgreePromptEvt(d: any) { setAgreePrompt({ requestedByClientId: d.requestedByClientId }); }
    function onAgreeStateEvt(d: any) { setAgreeState({ yesHost: !!d.yesHost, yesGuest: !!d.yesGuest }); }
    function onStatus(d: any) {
      setLocalSnap(prev => prev && prev.roomId === props.roomId ? { ...prev, status: d.status } : prev);
    }
    function onCountdown(d: any) {
      setLocalSnap(prev => prev && prev.roomId === props.roomId ? { ...prev, countdownEndsAt: d.countdownEndsAt ?? null } : prev);
    }
    function onTurnBegin(d: any) {
      setLocalSnap(prev => prev && prev.roomId === props.roomId ? { ...prev, activeTurnClientId: d.activeTurnClientId ?? null, turnEndsAt: d.turnEndsAt ?? null } : prev);
      setMoreTimePrompt(null);
    }
    function onMoreTimeRequest(d: any) {
      if (d.roomId && d.roomId !== props.roomId) return;
      if (d.targetClientId !== props.clientId) return;
      setMoreTimePrompt({
        requestId: String(d.requestId || ""),
        requestedByClientId: String(d.requestedByClientId || ""),
        requestedByUsername: String(d.requestedByUsername || "Your opponent"),
        seconds: Number(d.seconds) || 0
      });
    }
    function onTimeExtended(d: any) {
      setLocalSnap(prev => prev && prev.roomId === props.roomId ? { ...prev, turnEndsAt: d.turnEndsAt ?? prev.turnEndsAt } : prev);
      setMoreTimePrompt(prev => prev?.requestId === d.requestId ? null : prev);
      if (d.requestedByClientId === props.clientId) {
        alert(`Extra time granted: ${fmtMsRemaining((Number(d.seconds) || 0) * 1000)}`);
      }
    }
    function onMoreTimeDenied() {
      setMoreTimePrompt(null);
      alert("Your opponent denied the extra time request.");
    }

    socket.on("room:snapshot", onSnap);
    socket.on("node:added", onNodeAdded);
    socket.on("node:updated", onNodeUpdated);
    socket.on("room:viewers", onViewers);
    socket.on("room:ended", onEnded);
    socket.on("room:agree_prompt", onAgreePromptEvt);
    socket.on("room:agree_state", onAgreeStateEvt);
    socket.on("room:status", onStatus);
    socket.on("turn:countdown", onCountdown);
    socket.on("turn:begin", onTurnBegin);
    socket.on("turn:more_time_request", onMoreTimeRequest);
    socket.on("turn:time_extended", onTimeExtended);
    socket.on("turn:more_time_denied", onMoreTimeDenied);

    props.requireUsername((resolvedUsername) => {
      // try to join as debater (guest); if taken, fall back to observer
      socket.emit("room:join", { roomId: props.roomId, clientId: props.clientId, username: resolvedUsername, mode: "debater" }, (res: any) => {
        if (res?.ok) return;
        socket.emit("room:join", { roomId: props.roomId, clientId: props.clientId, username: resolvedUsername, mode: "observer" }, (res2: any) => {
          if (!res2?.ok) { alert(res2?.error || res?.error || "Join failed"); props.onLeave(); }
        });
      });
    });

    return () => {
      socket.off("room:snapshot", onSnap);
      socket.off("node:added", onNodeAdded);
      socket.off("node:updated", onNodeUpdated);
      socket.off("room:viewers", onViewers);
      socket.off("room:ended", onEnded);
      socket.off("room:agree_prompt", onAgreePromptEvt);
      socket.off("room:agree_state", onAgreeStateEvt);
      socket.off("room:status", onStatus);
      socket.off("turn:countdown", onCountdown);
      socket.off("turn:begin", onTurnBegin);
      socket.off("turn:more_time_request", onMoreTimeRequest);
      socket.off("turn:time_extended", onTimeExtended);
      socket.off("turn:more_time_denied", onMoreTimeDenied);

      socket.emit("room:leave", { roomId: props.roomId, clientId: props.clientId });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.roomId]);

  const layoutInfo = useMemo(() => snap ? computeLayout(snap.nodes) : { layout: {}, bounds: { minX:0, minY:0, maxX:0, maxY:0 } }, [snap?.nodes]);
  const canvasWorldWidth = Math.max(1800, (layoutInfo as any).bounds.maxX + 900);
  const canvasWorldHeight = Math.max(1200, (layoutInfo as any).bounds.maxY + 800);

  const canActAsDebater = snap?.role === "host" || snap?.role === "guest";
  const isMyTurn = !!snap?.activeTurnClientId && snap.activeTurnClientId === props.clientId;
  const inProgress = snap?.status === "in_progress";
  const waiting = snap?.status === "waiting";
  const ended = snap?.status === "ended";

  useEffect(() => {
    if (!isMyTurn) setDraftTextByNode({});
  }, [isMyTurn]);

  useEffect(() => { scaleRef.current = scale; }, [scale]);
  useEffect(() => { panRef.current = pan; }, [pan]);
  useEffect(() => {
    worldSizeRef.current = { width: canvasWorldWidth, height: canvasWorldHeight };
    const clamped = clampPan(panRef.current, scaleRef.current);
    panRef.current = clamped;
    setPan(clamped);
  }, [canvasWorldWidth, canvasWorldHeight, scale]);

  const countdownRemaining = snap?.countdownEndsAt ? (snap.countdownEndsAt - now) : null;
  const turnRemaining = snap?.turnEndsAt ? (snap.turnEndsAt - now) : null;

  function addChild(parentId: string) {
    if (!snap) return;
    socket.emit("node:add_child", { roomId: snap.roomId, clientId: props.clientId, parentId, text: "" }, (res: any) => {
      if (!res?.ok) alert(res?.error || "Could not add node");
    });
  }

  function updateNodeText(nodeId: string, text: string) {
    setDraftTextByNode(prev => ({ ...prev, [nodeId]: text }));
    if (!snap) return;

    if (updateTimers.current[nodeId]) clearTimeout(updateTimers.current[nodeId]);
    updateTimers.current[nodeId] = setTimeout(() => {
      socket.emit("node:update", { roomId: snap.roomId, clientId: props.clientId, nodeId, text }, () => {});
    }, 180);
  }

  function passTurn() {
    if (!snap) return;
    socket.emit("turn:pass", { roomId: snap.roomId, clientId: props.clientId });
  }
  function endCorrectness() {
    if (!snap) return;
    socket.emit("room:end_correctness", { roomId: snap.roomId, clientId: props.clientId });
  }
  function requestAgreeToDisagree() {
    if (!snap) return;
    socket.emit("room:request_agree_to_disagree", { roomId: snap.roomId, clientId: props.clientId });
  }
  function parseTimeRequest(raw: string) {
    const cleaned = raw.trim().toLowerCase();
    let seconds = 0;
    const colon = cleaned.match(/^(\d+)\s*:\s*(\d{1,2})$/);
    const minutes = cleaned.match(/^(\d+(?:\.\d+)?)\s*m(?:in(?:ute)?s?)?$/);
    const plain = cleaned.match(/^(\d+(?:\.\d+)?)\s*s?(?:ec(?:ond)?s?)?$/);
    if (colon) seconds = Number(colon[1]) * 60 + Number(colon[2]);
    else if (minutes) seconds = Number(minutes[1]) * 60;
    else if (plain) seconds = Number(plain[1]);

    seconds = Math.round(seconds);
    if (!Number.isFinite(seconds) || seconds < 10) return { seconds: 0, error: "Ask for at least 10 seconds." };
    if (seconds > 10 * 60) return { seconds: 0, error: "Ask for 10 minutes or less." };
    return { seconds, error: null };
  }

  function requestMoreTime() {
    if (!snap) return;
    if (!isMyTurn) { alert("You can only ask for more time during your turn."); return; }
    setMoreTimeError(null);
    setMoreTimeModalOpen(true);
  }

  function submitMoreTimeRequest(e?: React.FormEvent) {
    e?.preventDefault();
    if (!snap) return;
    const parsed = parseTimeRequest(moreTimeInput);
    if (parsed.error) {
      setMoreTimeError(parsed.error);
      return;
    }

    socket.emit("turn:request_more_time", { roomId: snap.roomId, clientId: props.clientId, seconds: parsed.seconds }, (res: any) => {
      if (!res?.ok) {
        setMoreTimeError(res?.error || "Could not request more time");
        return;
      }
      setMoreTimeModalOpen(false);
      setMoreTimeError(null);
    });
  }
  function respondAgree(yes: boolean) {
    if (!snap) return;
    socket.emit("room:respond_agree_to_disagree", { roomId: snap.roomId, clientId: props.clientId, yes });
  }
  function respondMoreTime(accept: boolean) {
    if (!snap || !moreTimePrompt) return;
    const requestId = moreTimePrompt.requestId;
    socket.emit("turn:respond_more_time", {
      roomId: snap.roomId,
      clientId: props.clientId,
      requestId,
      accept
    }, (res: any) => {
      if (!res?.ok) {
        alert(res?.error || "Could not respond to time request");
        return;
      }
      setMoreTimePrompt(prev => prev?.requestId === requestId ? null : prev);
    });
  }

  function conclusionText() {
    const reason = endedMeta?.reason;
    if (reason === "agree_to_disagree") return "Conclusion: both debaters agreed to disagree.";
    if (reason === "correctness") {
      const concededBy = endedMeta?.concededBy || "One debater";
      const correctUser = endedMeta?.correctUser || "the other debater";
      return `Conclusion: ${concededBy} conceded that ${correctUser} was correct.`;
    }
    if (reason === "abandoned") return `Conclusion: discussion abandoned${endedMeta?.abandonedBy ? ` by ${endedMeta.abandonedBy}` : ""}.`;
    return "Conclusion: discussion ended.";
  }

  function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number) {
    const words = String(text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    const lines: string[] = [];
    let line = "";

    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= maxWidth) {
        line = test;
      } else {
        if (line) lines.push(line);
        line = word;
      }
      if (lines.length >= maxLines) break;
    }
    if (line && lines.length < maxLines) lines.push(line);

    if (lines.length === maxLines && words.length > 0) {
      let last = lines[lines.length - 1];
      while (last.length > 0 && ctx.measureText(`${last}...`).width > maxWidth) {
        last = last.slice(0, -1);
      }
      lines[lines.length - 1] = `${last}...`;
    }
    return lines.length ? lines : [""];
  }

  function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function exportImage() {
    if (!snap) return;
    const layout = (layoutInfo as any).layout as Record<string, { x: number; y: number }>;
    const bounds = (layoutInfo as any).bounds as { minX: number; minY: number; maxX: number; maxY: number };
    const nodeW = 320;
    const nodeH = 110;
    const headerH = 210;
    const margin = 72;
    const footerH = 88;
    const contentW = Math.max(900, bounds.maxX - bounds.minX + margin * 2);
    const contentH = Math.max(420, bounds.maxY - bounds.minY + margin * 2);
    const width = Math.min(5000, contentW);
    const height = Math.min(5000, headerH + contentH + footerH);
    const offsetX = margin - bounds.minX;
    const offsetY = headerH + margin - bounds.minY;

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = "#fbfdff";
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = "#f1f6fb";
    for (let x = 0; x < width; x += 28) {
      for (let y = headerH; y < height - footerH; y += 28) {
        ctx.beginPath();
        ctx.arc(x, y, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const gradient = ctx.createLinearGradient(0, 0, width, 0);
    gradient.addColorStop(0, "#4da3c6");
    gradient.addColorStop(0.55, "#18378a");
    gradient.addColorStop(1, "#4ca2bf");
    ctx.fillStyle = gradient;
    roundRect(ctx, 36, 32, width - 72, 120, 24);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.font = "800 34px Inter, Arial, sans-serif";
    ctx.fillText("Flowchat", 68, 82);
    ctx.font = "700 18px Inter, Arial, sans-serif";
    ctx.fillText(`${snap.host?.username ?? "Host"} vs ${snap.guest?.username ?? "Guest"} · Room ${snap.roomId}`, 68, 116);

    ctx.textAlign = "right";
    ctx.font = "800 20px Inter, Arial, sans-serif";
    ctx.fillText(conclusionText(), width - 68, 84);
    ctx.font = "600 15px Inter, Arial, sans-serif";
    ctx.fillText(new Date().toLocaleDateString(), width - 68, 116);
    ctx.textAlign = "left";

    ctx.strokeStyle = "#9aacc0";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    for (const n of snap.nodes) {
      if (!n.parentId) continue;
      const p = layout[n.parentId];
      const c = layout[n.id];
      if (!p || !c) continue;
      ctx.beginPath();
      ctx.moveTo(p.x + offsetX + nodeW / 2, p.y + offsetY + nodeH);
      ctx.lineTo(c.x + offsetX + nodeW / 2, c.y + offsetY);
      ctx.stroke();
    }

    for (const n of snap.nodes) {
      const pos = layout[n.id];
      if (!pos) continue;
      const x = pos.x + offsetX;
      const y = pos.y + offsetY;
      const isRoot = n.parentId === null;
      const isHost = n.authorRole === "host";

      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = isRoot ? "#18378a" : isHost ? "#2b78ba" : "#4ca2bf";
      ctx.lineWidth = isRoot ? 3 : 2;
      roundRect(ctx, x, y, nodeW, nodeH, 18);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isRoot ? "#18378a" : isHost ? "#2b78ba" : "#4ca2bf";
      ctx.font = "800 13px Inter, Arial, sans-serif";
      const label = isRoot ? "Root claim" : isHost ? (snap.host?.username ?? "Host") : (snap.guest?.username ?? "Guest");
      ctx.fillText(label, x + 18, y + 26);

      ctx.fillStyle = "#20364d";
      ctx.font = "600 17px Inter, Arial, sans-serif";
      const lines = wrapCanvasText(ctx, n.text || "(empty)", nodeW - 36, 3);
      lines.forEach((line, i) => ctx.fillText(line, x + 18, y + 56 + i * 22));
    }

    ctx.fillStyle = "#183052";
    ctx.font = "800 18px Inter, Arial, sans-serif";
    ctx.fillText(conclusionText(), 68, height - 44);

    canvas.toBlob(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `flowchat_${snap.roomId}.png`;
      a.click();
      URL.revokeObjectURL(url);
    }, "image/png");
  }

  function setView(nextScale: number, nextPan: { x: number; y: number }) {
    const clampedPan = clampPan(nextPan, nextScale);
    scaleRef.current = nextScale;
    panRef.current = clampedPan;
    setScale(nextScale);
    setPan(clampedPan);
  }

  function clampPan(nextPan: { x: number; y: number }, nextScale = scaleRef.current) {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return nextPan;

    const worldWidth = worldSizeRef.current.width * nextScale;
    const worldHeight = worldSizeRef.current.height * nextScale;

    const clampAxis = (value: number, viewport: number, world: number) => {
      if (world <= viewport) return (viewport - world) / 2;
      return Math.min(0, Math.max(viewport - world, value));
    };

    return {
      x: clampAxis(nextPan.x, rect.width, worldWidth),
      y: clampAxis(nextPan.y, rect.height, worldHeight)
    };
  }

  function zoomAt(clientX: number, clientY: number, nextScale: number, rect: DOMRect) {
    const currentScale = scaleRef.current;
    const currentPan = panRef.current;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const worldX = (x - currentPan.x) / currentScale;
    const worldY = (y - currentPan.y) / currentScale;
    setView(nextScale, {
      x: x - worldX * nextScale,
      y: y - worldY * nextScale
    });
  }

  function zoomByStep(step: number) {
    const next = Math.min(1.8, Math.max(0.28, scaleRef.current + step));
    setView(next, panRef.current);
  }

  // Wheel/trackpad pans normally; pinch or Ctrl/Command-scroll zooms at the cursor.
  function onWheel(e: React.WheelEvent) {
    e.preventDefault();
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      const nextPan = {
        x: panRef.current.x - e.deltaX,
        y: panRef.current.y - e.deltaY
      };
      const clampedPan = clampPan(nextPan);
      panRef.current = clampedPan;
      setPan(clampedPan);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const factor = Math.exp(-e.deltaY * 0.0012);
    const next = Math.min(1.8, Math.max(0.28, scaleRef.current * factor));
    zoomAt(e.clientX, e.clientY, next, rect);
  }

  // Pointer-based pinch zoom + pan
  function onPointerDown(e: React.PointerEvent) {
    // Don't start panning/zooming gestures when interacting with controls
    const el = e.target as HTMLElement;
    if (el?.closest?.("button, textarea, input")) return;
    e.preventDefault();
    (e.currentTarget as any).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.current.size === 2) {
      const pts = Array.from(pointers.current.values());
      const dx = pts[0].x - pts[1].x;
      const dy = pts[0].y - pts[1].y;
      const dist = Math.hypot(dx, dy);
      const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      pinchStart.current = { dist, scale: scaleRef.current, pan: panRef.current, mid };
    }
  }
  function onPointerMove(e: React.PointerEvent) {
    const el = e.target as HTMLElement;
    if (el?.closest?.("button, textarea, input")) return;
    if (!pointers.current.has(e.pointerId)) return;
    e.preventDefault();
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.current.size === 1 && !pinchStart.current) {
      const pt = pointers.current.get(e.pointerId)!;
      const prev = (e.currentTarget as any).__prevSingle as { x: number; y: number } | null;
      if (prev) {
        const nextPan = {
          x: panRef.current.x + (pt.x - prev.x),
          y: panRef.current.y + (pt.y - prev.y)
        };
        const clampedPan = clampPan(nextPan);
        panRef.current = clampedPan;
        setPan(clampedPan);
      }
      (e.currentTarget as any).__prevSingle = { x: pt.x, y: pt.y };
      return;
    }

    if (pointers.current.size === 2 && pinchStart.current) {
      const pts = Array.from(pointers.current.values());
      const dx = pts[0].x - pts[1].x;
      const dy = pts[0].y - pts[1].y;
      const dist = Math.hypot(dx, dy);
      const factor = dist / Math.max(1, pinchStart.current.dist);
      const nextScale = Math.min(1.6, Math.max(0.35, pinchStart.current.scale * factor));
      const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      const start = pinchStart.current;
      const worldX = (start.mid.x - start.pan.x) / start.scale;
      const worldY = (start.mid.y - start.pan.y) / start.scale;
      setView(nextScale, {
        x: mid.x - worldX * nextScale,
        y: mid.y - worldY * nextScale
      });
    }
  }
  function onPointerUp(e: React.PointerEvent) {
    pointers.current.delete(e.pointerId);
    (e.currentTarget as any).__prevSingle = null;
    if (pointers.current.size < 2) pinchStart.current = null;
  }

  if (!snap) return <main className="roomPage"><div className="roomToolbar">Joining room {props.roomId}...</div></main>;

  const friendLabel =
    snap.role === "host" ? (snap.guest?.username ? `your friend (${snap.guest.username})` : "your friend") :
    snap.role === "guest" ? (snap.host?.username ? `your friend (${snap.host.username})` : "your friend") :
    "the debaters";
  const currentSpeakerName =
    !snap.activeTurnClientId ? "Waiting" :
    snap.activeTurnClientId === props.clientId ? (props.username || "You") :
    snap.role === "host" ? (snap.guest?.username || "Guest") :
    snap.role === "guest" ? (snap.host?.username || "Host") :
    "Debater";
  const latestActiveNode = snap.activeTurnClientId
    ? [...snap.nodes].reverse().find(n => n.authorClientId === snap.activeTurnClientId)
    : null;
  const liveText = latestActiveNode
    ? (draftTextByNode[latestActiveNode.id] ?? latestActiveNode.text ?? "")
    : "";
  const timerMs = turnRemaining ?? countdownRemaining ?? 0;
  const timerTotalMs = snap.turnSeconds * 1000;
  const timerProgress = inProgress && timerTotalMs > 0
    ? Math.max(0, Math.min(1, timerMs / timerTotalMs))
    : 0;
  const canvasTransform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;

  return (
    <main className="roomPage">
      <div className="discussionTopHud">
        <div className="hudTimer">
          <span className="timerPie" style={{ "--timer-progress": `${timerProgress * 360}deg` } as React.CSSProperties} />
          <span>{inProgress ? fmtMsRemaining(timerMs) : waiting && countdownRemaining ? `${Math.ceil(countdownRemaining / 1000)}s` : "--:--"}</span>
        </div>

        <div className="hudLeftActions">
          <button className="iconButton" title="Ask for more time" disabled={!inProgress || !isMyTurn} onClick={requestMoreTime}>
            <span className="clockPlusIcon" />
          </button>
          <button className="iconButton" title="Cede turn" disabled={!isMyTurn} onClick={passTurn}>
            <span className="clockArrowIcon" />
          </button>
        </div>

        <div className="hudClaim">
          <div className="hudClaimText">{snap.title || "Untitled claim"}</div>
          <div className="hudClaimRule" />
        </div>

        <button className="menuButton" title="Debate settings" onClick={() => alert("Debate settings are a placeholder for now.")}>
          <span />
          <span />
          <span />
        </button>
      </div>

      {agreePrompt && inProgress && canActAsDebater && (
        <div className="roomNotice floatingNotice">
          <div style={{ fontWeight: 800, marginBottom: 6 }}>Agree to disagree?</div>
          <div className="small muted" style={{ marginBottom: 10 }}>Both debaters must say yes.</div>
          <div className="row">
            <button className="btn primary" onClick={() => respondAgree(true)}>Yes</button>
            <button className="btn" onClick={() => respondAgree(false)}>No</button>
            {agreeState && (
              <span className="pill">Host: <b style={{ marginLeft: 6 }}>{agreeState.yesHost ? "Yes" : "No"}</b> · Guest: <b style={{ marginLeft: 6 }}>{agreeState.yesGuest ? "Yes" : "No"}</b></span>
            )}
          </div>
        </div>
      )}

      {moreTimeModalOpen && (
        <div className="modalBackdrop" role="presentation" onMouseDown={() => setMoreTimeModalOpen(false)}>
          <form className="flowModal" onSubmit={submitMoreTimeRequest} onMouseDown={e => e.stopPropagation()}>
            <div className="modalHeader">
              <div>
                <h2>Ask for more time</h2>
                <p>Your opponent will be asked to approve this extension.</p>
              </div>
              <button type="button" className="modalClose" onClick={() => setMoreTimeModalOpen(false)}>×</button>
            </div>

            <label className="field">
              <span>Extra time</span>
              <input
                className="input"
                autoFocus
                value={moreTimeInput}
                onChange={e => {
                  setMoreTimeInput(e.target.value);
                  setMoreTimeError(null);
                }}
                placeholder="90, 1:30, or 2m"
              />
            </label>

            {moreTimeError && <div className="modalError">{moreTimeError}</div>}

            <div className="modalActions">
              <button type="button" className="btn" onClick={() => setMoreTimeModalOpen(false)}>Cancel</button>
              <button type="submit" className="btn primary">Send request</button>
            </div>
          </form>
        </div>
      )}

      {moreTimePrompt && inProgress && canActAsDebater && (
        <div className="roomNotice floatingNotice">
          <div style={{ fontWeight: 800, marginBottom: 6 }}>More time requested</div>
          <div className="small muted" style={{ marginBottom: 10 }}>
            <b>{moreTimePrompt.requestedByUsername}</b> is asking for <b>{fmtMsRemaining(moreTimePrompt.seconds * 1000)}</b> more.
          </div>
          <div className="row">
            <button className="btn primary" onClick={() => respondMoreTime(true)}>Grant time</button>
            <button className="btn" onClick={() => respondMoreTime(false)}>Deny</button>
          </div>
        </div>
      )}

      {ended && (
        <div className="roomNotice success floatingNotice">
          <div style={{ fontWeight: 800, marginBottom: 6 }}>Session ended</div>
          <div className="small muted" style={{ marginBottom: 10 }}>
            <b>{conclusionText()}</b>
            {endedMeta?.abandonedBy ? <> · Abandoned by <b>{endedMeta.abandonedBy}</b></> : null}
          </div>
          <div className="row">
            <button className="btn primary" onClick={exportImage}>Download image</button>
            <button className="btn" onClick={props.onLeave}>Leave</button>
          </div>
        </div>
      )}

      <div
        ref={canvasRef}
        className="canvasWrap"
        style={{ touchAction: "none" }}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div
          className="canvasGrid"
          style={{
            transform: canvasTransform,
            width: canvasWorldWidth,
            height: canvasWorldHeight
          }}
        />

        <svg width="100%" height="100%" style={{ position: "absolute", left: 0, top: 0 }}>
          {snap.nodes.map(n => {
            if (!n.parentId) return null;
            const p = (layoutInfo as any).layout[n.parentId];
            const c = (layoutInfo as any).layout[n.id];
            if (!p || !c) return null;

            const x1 = (p.x + 160) * scale + pan.x;
            const y1 = (p.y + 110) * scale + pan.y;
            const x2 = (c.x + 160) * scale + pan.x;
            const y2 = (c.y) * scale + pan.y;

            return <line key={`${n.parentId}-${n.id}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#808080" strokeWidth={2} />;
          })}
        </svg>

        <div
          className="canvasInner"
          style={{
            transform: canvasTransform,
            width: canvasWorldWidth,
            height: canvasWorldHeight
          }}
        >
          {snap.nodes.map(n => {
            const pos = (layoutInfo as any).layout[n.id] || { x: 0, y: 0 };
            const editable = inProgress && isMyTurn && n.authorClientId === props.clientId && n.createdTurnId && snap.activeTurnClientId === props.clientId;
            const canAddChild = inProgress && isMyTurn && canActAsDebater;

            return (
              <div key={n.id} className="node" style={{ left: pos.x, top: pos.y }}>
                <div className="nodeHeader">
                  <span className="small muted">
                    {n.parentId === null ? "Root claim" : (n.authorRole === "host" ? "Host" : "Guest")}
                  </span>
                  <div className="row" style={{ gap: 6 }}>
                    <button className="btn primary" disabled={!canAddChild} onClick={() => addChild(n.id)} title="Add child">+ child</button>
                  </div>
                </div>

                {editable ? (
                  <textarea
                    value={draftTextByNode[n.id] ?? n.text ?? ""}
                    onChange={(e) => updateNodeText(n.id, e.target.value)}
                    placeholder="Type your point…"
                    style={{ width: "100%", marginTop: 8, minHeight: 80, resize: "vertical" }}
                  />
                ) : (
                  <div style={{ whiteSpace: "pre-wrap", marginTop: 8 }}>{n.text}</div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className={uiHidden ? "discussionBottomDock hidden" : "discussionBottomDock"}>
        <div className="speakerCluster">
          <div className="speakerAvatar" />
          <div>
            <div className="speakerName">{currentSpeakerName}</div>
            <div className="typingLabel">{inProgress ? "Typing..." : snap.status}</div>
          </div>
        </div>

        <div className="liveTextBar">
          {liveText.trim() || `${snap.host?.username ?? "Host"} vs ${snap.guest?.username ?? "Guest"} · ${snap.viewersCount} spectators · ${snap.roomId}`}
        </div>

        <div className="bottomActions">
          <button className="iconButton" title="Agree to disagree" disabled={!inProgress || !canActAsDebater} onClick={requestAgreeToDisagree}>
            <span className="handshakeIcon" />
          </button>
          <button className="iconButton dangerIcon" title={`Concede that ${friendLabel} is correct`} disabled={!inProgress || !canActAsDebater} onClick={endCorrectness}>
            <span className="concedeIcon" />
          </button>
          <button className="iconButton" title="Hide UI" onClick={() => setUiHidden(true)}>
            <span className="chevronDownIcon" />
          </button>
        </div>
      </div>

      {uiHidden && (
        <button className="showUiButton" onClick={() => setUiHidden(false)}>Show UI</button>
      )}
    </main>
  );
}
