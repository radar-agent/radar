// The Flow page's layouts, by ELK's layered layout, left to right, in the same Web Worker the work graph uses: the
// stages and the ends work reaches (your review, Radar's decision, done), and a workflow's nodes, scopes and ends.
import type { ElkNode } from "elkjs/lib/elk-api";
import ELK from "elkjs/lib/elk-api.js";
import workerUrl from "elkjs/lib/elk-worker.min.js?url";
import type { Flow, WfDoc, WfNode } from "./api";

export const STAGE_W = 236;
export const STAGE_H = 112;
export const END_W = 140;
export const END_H = 44;

let elk: InstanceType<typeof ELK> | null = null;

/** Where each stage and end goes. */
export async function flowLayout(f: Flow): Promise<Map<string, { x: number; y: number }>> {
  elk ??= new ELK({ workerUrl });
  const ids = new Set(f.stages.map((s) => s.id));
  const ends = Object.keys(f.ends).filter((e) => f.stages.some((s) => s.next.some((n) => n.to === e)));
  const root: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.layered.spacing.nodeNodeBetweenLayers": "64",
      "elk.spacing.nodeNode": "20",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
      "elk.layered.cycleBreaking.strategy": "DEPTH_FIRST",
    },
    children: [
      ...f.stages.map((s) => ({ id: s.id, width: STAGE_W, height: STAGE_H })),
      ...ends.map((e) => ({ id: `end:${e}`, width: END_W, height: END_H })),
    ],
    edges: f.stages.flatMap((s) =>
      s.next
        .filter((n) => n.to !== s.id && (ids.has(n.to) || ends.includes(n.to)))
        .map((n, i) => ({ id: `${s.id}-${i}`, sources: [s.id], targets: [ids.has(n.to) ? n.to : `end:${n.to}`] })),
    ),
  };
  const out = await elk.layout(root);
  return new Map((out.children ?? []).map((c) => [c.id, { x: c.x ?? 0, y: c.y ?? 0 }]));
}

export const NODE_W = 228;
export const NODE_H = 86;
export const PILL_W = 128;
export const PILL_H = 36;

/** Where a box goes, relative to the scope it's in (as xyflow's `parentId` wants), and its size. */
export type Placed = { x: number; y: number; w: number; h: number };

/** The node a port (`triage.bug`) leaves from, and its outcome. */
export const portOf = (p: string): { node: string; port: string } | null => {
  const i = p.lastIndexOf(".");
  return i > 0 ? { node: p.slice(0, i), port: p.slice(i + 1) } : null;
};

/** Every node of a workflow, with the scope it's in ("" at the top). Ids are unique across the whole document. */
export function nodesOf(nodes: Record<string, WfNode>, scope = ""): { id: string; node: WfNode; scope: string }[] {
  return Object.entries(nodes).flatMap(([id, node]) => [{ id, node, scope }, ...(node.nodes ? nodesOf(node.nodes, id) : [])]);
}

/** The edges of a workflow, one per pair of boxes, labelled with the outcomes that take it: a node's `after`, a scope's
 *  exits (to a pill inside it) and the run's ends (to a pill at the top). */
export function edgesOf(d: WfDoc): { source: string; target: string; outcomes: string[] }[] {
  const by = new Map<string, { source: string; target: string; outcomes: string[] }>();
  const add = (source: string, target: string, outcome: string) => {
    const k = `${source}->${target}`;
    const e = by.get(k) ?? { source, target, outcomes: [] };
    if (!e.outcomes.includes(outcome)) e.outcomes.push(outcome);
    by.set(k, e);
  };
  for (const { id, node } of nodesOf(d.nodes)) {
    for (const a of node.after ?? []) {
      const p = portOf(a);
      if (p) add(p.node, id, p.port);
    }
    for (const [x, ps] of Object.entries(node.exits ?? {}))
      for (const a of ps) {
        const p = portOf(a);
        if (p) add(p.node, `exit:${id}:${x}`, p.port);
      }
  }
  for (const [e, ps] of Object.entries(d.ends))
    for (const a of ps) {
      const p = portOf(a);
      if (p) add(p.node, `end:${e}`, p.port);
    }
  return [...by.values()];
}

/** Where each node, scope, exit and end of a workflow goes: ELK's layered layout, left to right, with each scope a box
 *  laid out around its own graph. */
export async function nodesLayout(d: WfDoc): Promise<Map<string, Placed>> {
  elk ??= new ELK({ workerUrl });
  const ids = new Set(nodesOf(d.nodes).map((x) => x.id));
  const graph = (nodes: Record<string, WfNode>): ElkNode[] =>
    Object.entries(nodes).map(([id, n]) =>
      n.nodes
        ? {
            id,
            layoutOptions: { "elk.padding": "[top=40,left=16,bottom=16,right=16]" },
            children: [
              ...graph(n.nodes),
              ...Object.keys(n.exits ?? {}).map((x) => ({ id: `exit:${id}:${x}`, width: PILL_W, height: PILL_H })),
            ],
          }
        : { id, width: NODE_W, height: NODE_H },
    );
  const root: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.layered.spacing.nodeNodeBetweenLayers": "72",
      "elk.spacing.nodeNode": "24",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
    },
    children: [...graph(d.nodes), ...Object.keys(d.ends).map((e) => ({ id: `end:${e}`, width: PILL_W, height: PILL_H }))],
    edges: edgesOf(d)
      .filter((e) => ids.has(e.source) && e.source !== e.target)
      .map((e, i) => ({ id: `e${i}`, sources: [e.source], targets: [e.target] })),
  };
  const out = await elk.layout(root);
  const at = new Map<string, Placed>();
  const put = (ns: ElkNode[] | undefined) => {
    for (const n of ns ?? []) {
      at.set(n.id, { x: n.x ?? 0, y: n.y ?? 0, w: n.width ?? NODE_W, h: n.height ?? NODE_H });
      put(n.children);
    }
  };
  put(out.children);
  return at;
}
