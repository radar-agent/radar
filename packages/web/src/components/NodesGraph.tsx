// A workflow (the flows module) as a graph: each node a card with its type, what it does, its numbers (how often it
// ran and how it ended) and its problems; a group or loop a box around its own graph, with its exits inside; an arrow
// per pair of nodes labelled with the outcomes that take it; and the run's ends. With a run picked, the nodes it's at
// now are ringed and the ones it passed are marked with how they ended.
import "@xyflow/react/dist/style.css";
import { Background, Controls, type Edge, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow } from "@xyflow/react";
import { memo, useEffect, useMemo, useState } from "react";
import type { WfDoc, WfEdgeNumbers, WfNode, WfNodeNumbers, WfProblem, WfRunNode } from "@/lib/api";
import { edgesOf, NODE_H, NODE_W, nodesLayout, nodesOf, PILL_H, PILL_W, type Placed } from "@/lib/flow";
import { cn } from "@/lib/utils";

type CardData = { id: string; n: WfNode; numbers?: WfNodeNumbers; problems: WfProblem[]; at?: WfRunNode };

/** The type's short name: `core/agent@1` is agent; a plugin's keeps its plugin. */
export const typeName = (t: string) => t.replace(/^core\//, "").replace(/@\d+$/, "");

/** What a node does, in a line: its title or its ticket's, the workflow it runs, its commands, or its question. */
export function doesText(n: WfNode): string {
  const p = n.params ?? {};
  const s = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
  if (n.title) return n.title;
  if (Array.isArray(p.cases))
    return `chooses ${[...(p.cases as { outcome?: string }[]).map((c) => c.outcome ?? "?"), s("otherwise")].filter(Boolean).join(" | ")}`;
  return (
    s("title") ||
    s("question") ||
    (s("workflow") ? `runs ${s("workflow")}` : "") ||
    (Array.isArray(p.commands) ? (p.commands as string[]).join("; ") : "") ||
    s("event") ||
    s("every") ||
    s("at") ||
    s("for") ||
    s("signal") ||
    typeName(n.type)
  );
}

/** Its numbers in a line: how often it ran and its commonest outcomes. */
function numbersText(x: WfNodeNumbers): string {
  const top = Object.entries(x.outcomes)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([o, k]) => `${o} ${Math.round((k / Math.max(1, x.ran)) * 100)}%`);
  return [`ran ${x.ran}`, ...top, x.minutes !== null ? `${Math.round(x.minutes)}m` : ""].filter(Boolean).join(" · ");
}

const Card = memo(function Card({ data }: NodeProps<Node<CardData, "card">>) {
  const { id, n, numbers, problems, at } = data;
  const error = problems.some((p) => p.level === "error");
  const p = n.params ?? {};
  const role = typeof p.role === "string" ? p.role : null;
  return (
    <div
      className={cn(
        "flex flex-col rounded-lg border-[1.5px] bg-card px-3 py-2 text-left",
        n.type.includes("ask") && "border-dashed",
        at?.status === "running" && "ring-2 ring-primary/60",
        at && at.status !== "running" && "opacity-80",
      )}
      style={{
        width: NODE_W,
        height: NODE_H,
        borderColor: error ? "var(--destructive)" : problems.length ? "rgb(217 119 6)" : "var(--border)",
      }}
      title={problems.map((x) => `${x.level}: ${x.message}${x.fix ? ` (${x.fix})` : ""}`).join("\n") || undefined}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-transparent" />
      <div className="flex items-center gap-1.5 font-mono text-[0.68rem] text-muted-foreground">
        <span className="truncate">{id}</span>
        <span className="ml-auto shrink-0">
          {typeName(n.type)}
          {n.join === "all" ? " · all" : typeof n.join === "object" ? ` · ${n.join.n} of ${n.after?.length ?? 0}` : ""}
          {n.policy?.timeout ? ` · ⏱${n.policy.timeout}` : ""}
          {n.policy?.retry ? ` · ↻${n.policy.retry.max}` : ""}
        </span>
      </div>
      <div className="mt-0.5 truncate text-[0.85rem] font-medium text-heading">{doesText(n)}</div>
      <div className="mt-auto truncate font-mono text-[0.7rem] text-muted-foreground">
        {at ? (
          <span className={at.status === "running" ? "text-primary" : ""}>
            {at.status === "running" ? `now${at.ticket ? ` · ${at.ticket}` : ""}` : at.status === "ended" ? `→ ${at.outcome}` : at.status}
          </span>
        ) : numbers?.ran ? (
          numbersText(numbers)
        ) : (
          (role ?? (n.outcomes?.length ? `outcomes ${n.outcomes.join("|")}` : ""))
        )}
      </div>
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-transparent" />
    </div>
  );
});

const Scope = memo(function Scope({ data }: NodeProps<Node<CardData & { w: number; h: number }, "scope">>) {
  const { id, n, at, w, h, problems } = data;
  const max = typeof n.params?.max === "number" ? n.params.max : null;
  return (
    <div
      className={cn("rounded-xl border-[1.5px] border-dashed bg-muted/30", at?.status === "running" && "ring-2 ring-primary/40")}
      style={{ width: w, height: h, borderColor: problems.some((p) => p.level === "error") ? "var(--destructive)" : "var(--primary)" }}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-transparent" />
      <div className="flex items-center gap-1.5 px-3 pt-2 font-mono text-[0.7rem] text-muted-foreground">
        <span className="text-heading">{id}</span>
        <span>
          {typeName(n.type)}
          {max ? ` ≤${max}` : ""}
        </span>
        <span className="truncate">{n.title ?? ""}</span>
      </div>
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-transparent" />
    </div>
  );
});

const Pill = memo(function Pill({ data }: NodeProps<Node<{ label: string; exit: boolean; reached: boolean }, "pill">>) {
  return (
    <div
      className={cn(
        "flex items-center justify-center rounded-full border border-dashed px-3 font-mono text-[0.75rem]",
        data.exit ? "bg-background text-muted-foreground" : "bg-muted text-muted-foreground",
        data.reached && "border-primary text-primary",
      )}
      style={{ width: PILL_W, height: PILL_H }}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-transparent" />
      {data.exit ? "↦ " : ""}
      {data.label}
    </div>
  );
});

const nodeTypes = { card: Card, scope: Scope, pill: Pill };

export default function NodesGraph({
  doc,
  shape,
  numbers,
  edgeNumbers = [],
  problems,
  run,
  end,
  height,
}: {
  doc: WfDoc;
  /** What identifies this document (its name and version): a new one is laid out again. */
  shape: string;
  numbers: WfNodeNumbers[];
  /** How often each outcome was taken: shown beside it on its edge. */
  edgeNumbers?: WfEdgeNumbers[];
  problems: WfProblem[];
  /** The picked run's nodes, newest attempt last. */
  run: WfRunNode[] | null;
  end: string | null;
  height: number;
}) {
  const [laid, setLaid] = useState<{ shape: string; at: Map<string, Placed> } | null>(null);
  const placed = laid?.shape === shape ? laid.at : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: lay out again only when the document changes
  useEffect(() => {
    let live = true;
    nodesLayout(doc).then((at) => live && setLaid({ shape, at }));
    return () => {
      live = false;
    };
  }, [shape]);
  const { nodes, edges } = useMemo(() => {
    if (!placed) return { nodes: [], edges: [] };
    const all = nodesOf(doc.nodes);
    const ids = new Set(all.map((x) => x.id));
    const num = new Map(numbers.map((x) => [x.node, x]));
    const atOf = new Map((run ?? []).map((x) => [x.node, x]));
    const shareOf = new Map(edgeNumbers.filter((x) => x.taken).map((x) => [x.from, Math.round(x.share * 100)]));
    const label = (source: string, outcomes: string[]) =>
      outcomes.map((o) => (shareOf.has(`${source}.${o}`) && !run ? `${o} ${shareOf.get(`${source}.${o}`)}%` : o)).join(" / ");
    const problemsOf = (id: string) =>
      problems.filter((p) => p.path === `nodes.${id}` || p.path.includes(`.${id}.`) || p.path.endsWith(`.${id}`));
    const pos = (id: string) => placed.get(id) ?? { x: 0, y: 0, w: NODE_W, h: NODE_H };
    const out: Node[] = [];
    // A scope comes before what's inside it, as xyflow wants parents first.
    for (const { id, node, scope } of all) {
      const p = pos(id);
      const base = { id, position: { x: p.x, y: p.y }, ...(scope ? { parentId: scope, extent: "parent" as const } : {}) };
      const data = { id, n: node, numbers: num.get(id), problems: problemsOf(id), at: atOf.get(id) };
      out.push(node.nodes ? { ...base, type: "scope", data: { ...data, w: p.w, h: p.h }, zIndex: -1 } : { ...base, type: "card", data });
      for (const x of Object.keys(node.exits ?? {})) {
        const xp = pos(`exit:${id}:${x}`);
        out.push({
          id: `exit:${id}:${x}`,
          type: "pill",
          parentId: id,
          extent: "parent",
          position: { x: xp.x, y: xp.y },
          data: { label: x, exit: true, reached: atOf.get(id)?.outcome === x },
          selectable: false,
        });
      }
    }
    for (const e of Object.keys(doc.ends)) {
      const p = pos(`end:${e}`);
      out.push({
        id: `end:${e}`,
        type: "pill",
        position: { x: p.x, y: p.y },
        data: { label: e, exit: false, reached: end === e },
        selectable: false,
      });
    }
    const edges: Edge[] = edgesOf(doc)
      .filter((e) => ids.has(e.source))
      .map((e) => {
        const taken = atOf.get(e.source)?.outcome;
        const on = Boolean(taken && e.outcomes.includes(taken));
        return {
          id: `${e.source}->${e.target}`,
          source: e.source,
          target: e.target,
          label: label(e.source, e.outcomes),
          labelStyle: { fontSize: 11, fontFamily: "var(--font-mono)", fill: "var(--foreground)" },
          labelBgStyle: { fill: "var(--background)" },
          labelBgPadding: [4, 2] as [number, number],
          markerEnd: { type: MarkerType.ArrowClosed },
          zIndex: 1,
          style: { strokeWidth: on ? 2 : 1.2, opacity: on ? 1 : 0.8, ...(on ? { stroke: "var(--primary)" } : {}) },
        };
      });
    return { nodes: out, edges };
  }, [doc, placed, numbers, edgeNumbers, problems, run, end]);
  return (
    <div className="rounded-xl border bg-background" style={{ height }}>
      <ReactFlow
        key={placed ? shape : "laying-out"}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ minZoom: 0.35, maxZoom: 1, padding: 0.08 }}
        minZoom={0.2}
        nodesDraggable={false}
        nodesConnectable={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={24} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
