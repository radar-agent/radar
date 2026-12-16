// The Flow page's layout: stages and the ends work reaches (your review, Radar's decision, done) placed by ELK's
// layered layout, left to right, in the same Web Worker the work graph uses.
import type { ElkNode } from "elkjs/lib/elk-api";
import ELK from "elkjs/lib/elk-api.js";
import workerUrl from "elkjs/lib/elk-worker.min.js?url";
import type { Flow, FlowsFlow } from "./api";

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

export const STEP_W = 220;
export const STEP_H = 84;

/** Where each step of a flow (the flows module) and each end it reaches goes, left to right from its start. */
export async function stepsLayout(f: FlowsFlow): Promise<Map<string, { x: number; y: number }>> {
  elk ??= new ELK({ workerUrl });
  const ids = new Set(f.steps.map((s) => s.id));
  const root: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.layered.spacing.nodeNodeBetweenLayers": "170",
      "elk.spacing.nodeNode": "28",
      "elk.spacing.edgeLabel": "4",
      "elk.layered.cycleBreaking.strategy": "DEPTH_FIRST",
    },
    children: [
      ...f.steps.map((s) => ({ id: s.id, width: STEP_W, height: STEP_H })),
      ...f.ends.map((e) => ({ id: `end:${e}`, width: END_W, height: END_H })),
    ],
    edges: f.steps.flatMap((s) =>
      [...new Set(s.on.map((o) => o.to))]
        .filter((to) => to !== s.id && (ids.has(to) || to.startsWith("end:")))
        .map((to) => ({ id: `${s.id}->${to}`, sources: [s.id], targets: [to] })),
    ),
  };
  const out = await elk.layout(root);
  return new Map((out.children ?? []).map((c) => [c.id, { x: c.x ?? 0, y: c.y ?? 0 }]));
}
