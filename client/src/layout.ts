import type { NodeT } from "./types";

type Pos = { x: number; y: number };
type Layout = Record<string, Pos>;

const NODE_W = 320;
const NODE_H = 110;
const X_GAP = 60;
const Y_GAP = 80;

function buildChildren(nodes: NodeT[]) {
  const children: Record<string, string[]> = {};
  const byId: Record<string, NodeT> = {};
  for (const n of nodes) byId[n.id] = n;

  for (const n of nodes) {
    if (!n.parentId) continue;
    if (!children[n.parentId]) children[n.parentId] = [];
    children[n.parentId].push(n.id);
  }
  for (const pid of Object.keys(children)) {
    children[pid].sort((a, b) => (byId[a]?.createdAt ?? 0) - (byId[b]?.createdAt ?? 0));
  }
  return children;
}

function subtreeWidth(id: string, children: Record<string, string[]>): number {
  const kids = children[id] || [];
  if (kids.length === 0) return 1;
  return kids.reduce((sum, k) => sum + subtreeWidth(k, children), 0);
}

export function computeLayout(nodes: NodeT[]) {
  const root = nodes.find(n => n.parentId === null);
  if (!root) return { layout: {} as Layout, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 } };

  const children = buildChildren(nodes);
  const layout: Layout = {};

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  function place(id: string, depth: number, leftUnits: number) {
    const wUnits = subtreeWidth(id, children);
    const xCenterUnits = leftUnits + wUnits / 2;

    const x = xCenterUnits * (NODE_W + X_GAP);
    const y = depth * (NODE_H + Y_GAP);

    layout[id] = { x, y };
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + NODE_W);
    maxY = Math.max(maxY, y + NODE_H);

    const kids = children[id] || [];
    let cur = leftUnits;
    for (const k of kids) {
      const kw = subtreeWidth(k, children);
      place(k, depth + 1, cur);
      cur += kw;
    }
  }

  place(root.id, 0, 0);

  if (!Number.isFinite(minX)) minX = 0;
  if (!Number.isFinite(minY)) minY = 0;
  if (!Number.isFinite(maxX)) maxX = 0;
  if (!Number.isFinite(maxY)) maxY = 0;

  return { layout, bounds: { minX, minY, maxX, maxY } };
}
