// The work graph's logic, apart from drawing it: ELK's layout (in a Web Worker, so a few hundred tickets don't block
// the page), the chain through a ticket, the critical path, and depth for the narrow-screen list.
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import ELK from "elkjs/lib/elk-api.js";
import workerUrl from "elkjs/lib/elk-worker.min.js?url";
import type { GraphEdge, GraphNode } from "./api";

export const NODE_W = 248;
export const NODE_H = 94;

let elk: InstanceType<typeof ELK> | null = null;

export type Placed = { x: number; y: number; w: number; h: number; parent: string | null };

/** Epics that hold tickets in view become boxes around them; everything else is a card. */
export function boxes(nodes: GraphNode[]): Set<string> {
  const ids = new Set(nodes.map((n) => n.id));
  return new Set(nodes.filter((n) => n.epic && ids.has(n.epic)).map((n) => n.epic as string));
}

/** Where each node goes: ELK's layered layout, left to right, epics as boxes. Positions are relative to the box. */
export async function layout(nodes: GraphNode[], edges: GraphEdge[]): Promise<Map<string, Placed>> {
  elk ??= new ELK({ workerUrl });
  const ids = new Set(nodes.map((n) => n.id));
  const box = boxes(nodes);
  const elkNodes = new Map<string, ElkNode>();
  for (const n of nodes)
    elkNodes.set(
      n.id,
      box.has(n.id)
        ? { id: n.id, children: [], layoutOptions: { "elk.padding": "[top=40,left=16,bottom=16,right=16]" } }
        : { id: n.id, width: NODE_W, height: NODE_H },
    );
  const root: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.layered.spacing.nodeNodeBetweenLayers": "56",
      "elk.spacing.nodeNode": "18",
      "elk.spacing.componentComponent": "28",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
      "elk.aspectRatio": "1.8",
    },
    children: [],
    edges: [],
  };
  for (const n of nodes) {
    const parent = n.epic && box.has(n.epic) && n.epic !== n.id ? elkNodes.get(n.epic) : undefined;
    (parent?.children ?? root.children)?.push(elkNodes.get(n.id) as ElkNode);
  }
  // Containment already shows an epic's tickets; parent_of between two cards (a task's subtasks) is drawn.
  const drawn = edges.filter((e) => ids.has(e.src) && ids.has(e.dst) && !(e.kind === "parent_of" && box.has(e.src)));
  root.edges = drawn.map((e, i): ElkExtendedEdge => ({ id: `e${i}`, sources: [e.src], targets: [e.dst] }));
  const out = await elk.layout(root);
  const placed = new Map<string, Placed>();
  const walk = (n: ElkNode, parent: string | null) => {
    for (const c of n.children ?? []) {
      placed.set(c.id, { x: c.x ?? 0, y: c.y ?? 0, w: c.width ?? NODE_W, h: c.height ?? NODE_H, parent });
      walk(c, c.id);
    }
  };
  walk(out, null);
  return placed;
}

/** Everything that blocks `id` (transitively) and everything it unblocks: the chain lit when you point at it. */
export function chain(id: string, edges: GraphEdge[]): Set<string> {
  const blocks = edges.filter((e) => e.kind === "blocks");
  const lit = new Set([id]);
  const go = (from: string, next: (e: GraphEdge) => [string, string]) => {
    const todo = [from];
    while (todo.length) {
      const at = todo.pop() as string;
      for (const e of blocks) {
        const [a, b] = next(e);
        if (a === at && !lit.has(b)) {
          lit.add(b);
          todo.push(b);
        }
      }
    }
  };
  go(id, (e) => [e.dst, e.src]);
  go(id, (e) => [e.src, e.dst]);
  return lit;
}

const open = (n: GraphNode) => n.tone !== "done" && n.tone !== "cancelled";

/** The longest chain of unfinished tickets along blockers: what limits when the work can finish. */
export function criticalPath(nodes: GraphNode[], edges: GraphEdge[]): string[] {
  const live = new Map(nodes.filter((n) => open(n) && n.type !== "epic").map((n) => [n.id, n]));
  const next = new Map<string, string[]>();
  for (const e of edges)
    if (e.kind === "blocks" && live.has(e.src) && live.has(e.dst)) next.set(e.src, [...(next.get(e.src) ?? []), e.dst]);
  const memo = new Map<string, string[]>();
  const longest = (id: string, seen: Set<string>): string[] => {
    const m = memo.get(id);
    if (m) return m;
    if (seen.has(id)) return [id];
    seen.add(id);
    let best: string[] = [];
    for (const d of next.get(id) ?? []) {
      const p = longest(d, seen);
      if (p.length > best.length) best = p;
    }
    seen.delete(id);
    const r = [id, ...best];
    memo.set(id, r);
    return r;
  };
  let best: string[] = [];
  for (const id of live.keys()) {
    const p = longest(id, new Set());
    if (p.length > best.length) best = p;
  }
  return best.length > 1 ? best : [];
}

/** How many blockers deep each ticket is (0: nothing blocks it), for the list a narrow screen shows. */
export function depths(nodes: GraphNode[], edges: GraphEdge[]): Map<string, number> {
  const into = new Map<string, string[]>();
  for (const e of edges) if (e.kind === "blocks") into.set(e.dst, [...(into.get(e.dst) ?? []), e.src]);
  const d = new Map<string, number>();
  const ids = new Set(nodes.map((n) => n.id));
  const of = (id: string, seen: Set<string>): number => {
    const k = d.get(id);
    if (k !== undefined) return k;
    if (seen.has(id)) return 0;
    seen.add(id);
    const v = Math.max(0, ...(into.get(id) ?? []).filter((s) => ids.has(s)).map((s) => of(s, seen) + 1));
    d.set(id, v);
    return v;
  };
  for (const n of nodes) of(n.id, new Set());
  return d;
}

export const TONE_LABEL: Record<GraphNode["tone"], string> = {
  queued: "Queued",
  working: "Being worked on",
  waiting: "Waiting on you",
  done: "Done",
  failed: "Failed or parked",
  cancelled: "Cancelled",
};
/** The CSS colour for a tone (the theme's --color-status-*; cancelled shares queued's gray). */
export const toneVar = (t: GraphNode["tone"]) => `var(--color-status-${t === "cancelled" ? "queued" : t})`;

export function since(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : s >= 60 ? `${Math.floor(s / 60)}m` : `${s}s`;
}

/** `claude/subscription/opus@high` → `opus@high`: the part that differs between workers. */
export const shortRoute = (r: string | null) => (r ? (r.split("/").at(-1) ?? r) : null);

export const fmtTokens = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);
