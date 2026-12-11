// The flow: each stage as a card with the role it runs and its numbers, arrows to where its work goes next, and the
// ends work reaches. Point at an arrow for when it's taken; click a stage for what it does and why it runs that role.
import "@xyflow/react/dist/style.css";
import { Background, Controls, type Edge, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow } from "@xyflow/react";
import { memo, useEffect, useMemo, useState } from "react";
import type { Flow, FlowNumbers, FlowStage } from "@/lib/api";
import { END_H, END_W, flowLayout, STAGE_H, STAGE_W } from "@/lib/flow";
import { cn } from "@/lib/utils";

const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));

/** A stage's numbers over every role and workflow that ran it. */
export function totals(ns: FlowNumbers[]) {
  const runs = ns.reduce((n, x) => n + x.runs, 0);
  const back = ns.reduce((n, x) => n + x.back, 0);
  const failed = ns.reduce((n, x) => n + x.failed, 0);
  const fresh = runs ? ns.reduce((n, x) => n + x.fresh * x.runs, 0) / runs : 0;
  return { runs, back, failed, fresh };
}

type StageData = { s: FlowStage; picked: boolean };

const StageCard = memo(function StageCard({ data }: NodeProps<Node<StageData, "stage">>) {
  const { s, picked } = data;
  const t = totals(s.numbers);
  const changed = s.role !== s.defaultRole;
  return (
    <div
      className={cn("flex flex-col rounded-lg border-[1.5px] bg-card px-3 py-2 text-left", picked && "ring-3 ring-ring")}
      style={{ width: STAGE_W, height: STAGE_H, borderColor: s.workflow ? "var(--primary)" : "var(--border)" }}
      title={`${s.about}\n\nRuns as ${s.role}: ${s.why}`}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-transparent" />
      <div className="flex items-center gap-1.5 font-mono text-[0.68rem] text-muted-foreground">
        <span className="truncate">{s.id}</span>
        <span className="ml-auto shrink-0">{s.runs === "oneshot" ? "one-shot" : "worker"}</span>
      </div>
      <div className="mt-0.5 truncate text-[0.85rem] font-medium text-heading">{s.title}</div>
      <div className="mt-1 truncate text-[0.78rem]">
        <span className={cn("font-mono", changed ? "text-primary" : "text-foreground")}>{s.role}</span>
        <span className="text-muted-foreground"> · {s.workflow ? s.workflow : "default"}</span>
      </div>
      <div className="mt-auto truncate font-mono text-[0.68rem] text-muted-foreground">
        {t.runs
          ? `${t.runs} run${t.runs === 1 ? "" : "s"}${t.back + t.failed ? ` · ${t.back}/${t.back + t.failed} back` : ""} · ${k(t.fresh)} tok/run`
          : "no runs in this window"}
      </div>
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-transparent" />
    </div>
  );
});

const EndCard = memo(function EndCard({ data }: NodeProps<Node<{ label: string }, "end">>) {
  return (
    <div
      className="flex items-center justify-center rounded-full border border-dashed bg-muted px-3 text-[0.8rem] text-muted-foreground"
      style={{ width: END_W, height: END_H }}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-transparent" />
      {data.label}
    </div>
  );
});

const nodeTypes = { stage: StageCard, end: EndCard };

export default function FlowGraph({
  flow,
  height,
  picked,
  onPick,
}: {
  flow: Flow;
  height: number;
  picked: string | null;
  onPick: (id: string | null) => void;
}) {
  const [placed, setPlaced] = useState<Map<string, { x: number; y: number }> | null>(null);
  const shape = useMemo(() => JSON.stringify(flow.stages.map((s) => [s.id, s.next.map((n) => n.to)])), [flow]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: lay out again only when the flow's shape changes
  useEffect(() => {
    let live = true;
    flowLayout(flow).then((p) => live && setPlaced(p));
    return () => {
      live = false;
    };
  }, [shape]);
  const { nodes, edges } = useMemo(() => {
    if (!placed) return { nodes: [], edges: [] };
    const ids = new Set(flow.stages.map((s) => s.id));
    const nodes: Node[] = [
      ...flow.stages.map(
        (s): Node<StageData, "stage"> => ({
          id: s.id,
          type: "stage",
          position: placed.get(s.id) ?? { x: 0, y: 0 },
          data: { s, picked: picked === s.id },
        }),
      ),
      ...Object.entries(flow.ends)
        .filter(([e]) => placed.has(`end:${e}`))
        .map(
          ([e, label]): Node<{ label: string }, "end"> => ({
            id: `end:${e}`,
            type: "end",
            position: placed.get(`end:${e}`) ?? { x: 0, y: 0 },
            data: { label },
            selectable: false,
          }),
        ),
    ];
    const edges: Edge[] = flow.stages.flatMap((s) =>
      s.next.map((n, i) => {
        const to = ids.has(n.to) ? n.to : `end:${n.to}`;
        const lit = picked === s.id;
        return {
          id: `${s.id}-${i}`,
          source: s.id,
          target: to,
          label: lit ? n.when : undefined,
          labelStyle: { fontSize: 11 },
          markerEnd: { type: MarkerType.ArrowClosed },
          style: { strokeWidth: lit ? 2 : 1.2, opacity: picked && !lit ? 0.25 : 0.8 },
          animated: lit,
        };
      }),
    );
    return { nodes, edges };
  }, [flow, placed, picked]);
  return (
    <div className="rounded-xl border bg-background" style={{ height }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ minZoom: 0.5, padding: 0.04 }}
        minZoom={0.2}
        nodesDraggable={false}
        nodesConnectable={false}
        onNodeClick={(_, n) => onPick(n.type === "stage" ? (picked === n.id ? null : n.id) : null)}
        onPaneClick={() => onPick(null)}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={24} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
