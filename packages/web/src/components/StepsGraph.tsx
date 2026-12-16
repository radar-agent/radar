// A flow (the flows module) as a graph: each step a card with what it runs (a ticket, another flow, branches at once, a
// question for the person) and its limits (timeout, retries, visits), an arrow per exit labelled with the states that
// take it (`otherwise` dashed), and the ends the flow reaches. A step with runs on it now says how many.
import "@xyflow/react/dist/style.css";
import { Background, Controls, type Edge, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow } from "@xyflow/react";
import { memo, useEffect, useMemo, useState } from "react";
import type { FlowsFlow, FlowsStep } from "@/lib/api";
import { END_H, END_W, STEP_H, STEP_W, stepsLayout } from "@/lib/flow";
import { cn } from "@/lib/utils";

type StepData = { s: FlowsStep; start: boolean; here: number };

const KIND_LABEL: Record<FlowsStep["kind"], string> = { ticket: "ticket", flow: "flow", parallel: "parallel", ask: "ask" };

/** What a step runs, in a line: its role, the flow it runs, its branches, or whom it asks. */
const runsText = (s: FlowsStep) =>
  s.kind === "flow"
    ? `runs ${s.flow}`
    : s.kind === "parallel"
      ? s.branches.map((b) => b.name).join(" ‖ ")
      : s.kind === "ask"
        ? s.does.replace(/^ask /, "asks ")
        : (s.role ?? "the stage's role");

/** Its limits, as badges: how long it may take, how often it retries, how often it may be visited. */
const limits = (s: FlowsStep) =>
  [s.timeout ? `⏱ ${s.timeout}` : "", s.retry ? `↻ ${s.retry.max}` : "", s.maxVisits ? `≤${s.maxVisits}×` : ""].filter(Boolean);

const StepCard = memo(function StepCard({ data }: NodeProps<Node<StepData, "step">>) {
  const { s, start, here } = data;
  return (
    <div
      className={cn(
        "flex flex-col rounded-lg border-[1.5px] bg-card px-3 py-2 text-left",
        s.kind === "ask" && "border-dashed",
        here > 0 && "ring-2 ring-primary/60",
      )}
      style={{ width: STEP_W, height: STEP_H, borderColor: s.kind === "ticket" ? "var(--border)" : "var(--primary)" }}
      title={s.does}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-transparent" />
      <div className="flex items-center gap-1.5 font-mono text-[0.68rem] text-muted-foreground">
        <span className="truncate">{s.id}</span>
        <span className="ml-auto shrink-0">
          {start ? "start · " : ""}
          {KIND_LABEL[s.kind]}
        </span>
      </div>
      <div className="mt-0.5 flex items-baseline gap-1.5">
        <span className="truncate text-[0.85rem] font-medium text-heading">{s.title}</span>
        {limits(s).map((l) => (
          <span key={l} className="shrink-0 rounded bg-muted px-1 font-mono text-[0.62rem] text-muted-foreground">
            {l}
          </span>
        ))}
      </div>
      <div className="mt-auto truncate font-mono text-[0.7rem] text-muted-foreground">
        {runsText(s)}
        {s.results.length ? ` · reports ${s.results.join("|")}` : ""}
        {here ? <span className="text-primary"> · {here} here</span> : null}
      </div>
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-transparent" />
    </div>
  );
});

const EndCard = memo(function EndCard({ data }: NodeProps<Node<{ label: string }, "end">>) {
  return (
    <div
      className="flex items-center justify-center rounded-full border border-dashed bg-muted px-3 font-mono text-[0.78rem] text-muted-foreground"
      style={{ width: END_W, height: END_H }}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-transparent" />
      {data.label}
    </div>
  );
});

const nodeTypes = { step: StepCard, end: EndCard };

export default function StepsGraph({ flow, here, height }: { flow: FlowsFlow; here: Record<string, number>; height: number }) {
  const [laid, setLaid] = useState<{ shape: string; at: Map<string, { x: number; y: number }> } | null>(null);
  const shape = useMemo(() => JSON.stringify([flow.name, flow.version]), [flow]);
  // A layout belongs to one flow's version: another's waits for its own, so the graph is fitted to what it shows.
  const placed = laid?.shape === shape ? laid.at : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: lay out again only when the flow changes
  useEffect(() => {
    let live = true;
    stepsLayout(flow).then((at) => live && setLaid({ shape, at }));
    return () => {
      live = false;
    };
  }, [shape]);
  const { nodes, edges } = useMemo(() => {
    if (!placed) return { nodes: [], edges: [] };
    const nodes: Node[] = [
      ...flow.steps.map(
        (s): Node<StepData, "step"> => ({
          id: s.id,
          type: "step",
          position: placed.get(s.id) ?? { x: 0, y: 0 },
          data: { s, start: s.id === flow.start, here: here[s.id] ?? 0 },
        }),
      ),
      ...flow.ends.map(
        (e): Node<{ label: string }, "end"> => ({
          id: `end:${e}`,
          type: "end",
          position: placed.get(`end:${e}`) ?? { x: 0, y: 0 },
          data: { label: e },
          selectable: false,
        }),
      ),
    ];
    // Exits from one step to the same place are one arrow, labelled with every state that takes it.
    const edges: Edge[] = flow.steps.flatMap((s) => {
      const by = new Map<string, string[]>();
      for (const o of s.on) by.set(o.to, [...(by.get(o.to) ?? []), o.state]);
      return [...by].map(([to, states]) => ({
        id: `${s.id}->${to}`,
        source: s.id,
        target: to,
        label: states.join(" / "),
        labelStyle: { fontSize: 11, fontFamily: "var(--font-mono)", fill: "var(--foreground)" },
        labelBgStyle: { fill: "var(--background)" },
        labelBgPadding: [4, 2] as [number, number],
        markerEnd: { type: MarkerType.ArrowClosed },
        style: { strokeWidth: 1.2, opacity: 0.85, ...(states.every((x) => x === "otherwise") ? { strokeDasharray: "4 3" } : {}) },
      }));
    });
    return { nodes, edges };
  }, [flow, placed, here]);
  return (
    <div className="rounded-xl border bg-background" style={{ height }}>
      <ReactFlow
        key={placed ? shape : "laying-out"}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ minZoom: 0.4, maxZoom: 1, padding: 0.08 }}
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
