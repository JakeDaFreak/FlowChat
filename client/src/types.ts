export type RoomStatus = "waiting" | "in_progress" | "ended";

export type NodeT = {
  id: string;
  parentId: string | null;
  authorClientId: string | null;
  authorRole: "host" | "guest";
  createdTurnId: string;
  text: string;
  createdAt: number;
};

export type RoomSnapshot = {
  roomId: string;
  code: string;
  title: string;
  tags: string[];
  turnSeconds: number;
  observersEnabled: boolean;
  listed: boolean;
  status: RoomStatus;
  createdAt: number;

  role: "host" | "guest" | "observer";
  host: { username: string } | null;
  guest: { username: string } | null;

  viewersCount: number;

  countdownEndsAt: number | null;
  activeTurnClientId: string | null;
  turnEndsAt: number | null;

  nodes: NodeT[];
};
