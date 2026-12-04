// The live work graph: tickets as cards coloured by where they stand, blockers as arrows, epics as boxes around their
// tickets. Layout (ELK) runs only when the graph's shape changes, so a status change recolours a card in place.
import "@xyflow/react/dist/style.css";
import {
  Background,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import { ExternalLinkIcon, GitPullRequestIcon, MessageCircleQuestionIcon, RouteIcon, SearchIcon, XIcon } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Graph, GraphNode, Tone } from "@/lib/api";
import {
  boxes,
  chain,
  criticalPath,
  depths,
  layout,
  NODE_H,
  NODE_W,
  type Placed,
  shortRoute,
  since,
  TONE_LABEL,
  toneVar,
} from "@/lib/graph";
import { href, navigate } from "@/lib/router";
import { cn } from "@/lib/utils";

type Look = { dim: boolean; lit: boolean; critical: boolean; now: number };
type TicketData = { n: GraphNode } & Look;
type EpicData = { n: GraphNode; done: number; total: number } & Look;

const TicketCard = memo(function TicketCard({ data }: NodeProps<Node<TicketData, "ticket">>) {
  const { n, dim, lit, critical, now } = data;
  return (
    <div
      className={cn(
        "flex flex-col rounded-lg border-[1.5px] bg-card px-3 py-2 text-left transition-opacity",
        dim && "opacity-25",
        n.tone === "cancelled" && "opacity-60",
      )}
      style={{
        width: NODE_W,
        height: NODE_H,
        borderColor: toneVar(n.tone),
        boxShadow: critical
          ? "0 0 0 3px color-mix(in oklab, var(--color-status-failed) 35%, transparent)"
          : n.ready
            ? "0 0 0 3px var(--ring)"
            : lit
              ? "0 0 0 3px color-mix(in oklab, var(--ring) 35%, transparent)"
              : undefined,
      }}
      title={`${n.title}\n${TONE_LABEL[n.tone]}${n.ready ? " · ready: starts next" : ""}`}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-transparent" />
      <div className="flex items-center gap-1.5 font-mono text-[0.68rem] text-muted-foreground">
        <span
          className={cn("size-2 shrink-0 rounded-full", n.tone === "working" && "animate-pulse")}
          style={{ background: toneVar(n.tone) }}
        />
        <span className="truncate">
          {n.id.replace(/^rd-/, "")} · {n.role}
        </span>
        {n.ready ? <span className="ml-auto shrink-0 text-primary">ready</span> : null}
      </div>
      <div className={cn("mt-1 line-clamp-2 text-[0.8rem] leading-snug text-heading", n.tone === "cancelled" && "line-through")}>
        {n.title}
      </div>
      <div className="mt-auto flex items-center gap-2 font-mono text-[0.65rem] text-muted-foreground">
        {n.worker ? (
          <span className="truncate">
            {since(n.worker.started, now)} · {shortRoute(n.worker.route) ?? "?"}
          </span>
        ) : null}
        {!n.worker && n.tone === "failed" ? (
          <span className="truncate" style={{ color: toneVar("failed") }}>
            {n.attempts} failed
          </span>
        ) : null}
        {n.asks ? (
          <span className="flex items-center gap-0.5" style={{ color: toneVar("waiting") }}>
            <MessageCircleQuestionIcon className="size-3" /> ask
          </span>
        ) : null}
        {n.pr ? (
          <span className="ml-auto flex shrink-0 items-center gap-0.5">
            <GitPullRequestIcon className="size-3" />
            {n.pr.rounds ? `round ${n.pr.rounds}` : n.pr.state.toLowerCase()}
          </span>
        ) : null}
      </div>
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-transparent" />
    </div>
  );
});

const EpicBox = memo(function EpicBox({ data }: NodeProps<Node<EpicData, "epic">>) {
  const { n, done, total, dim } = data;
  return (
    <div
      className={cn("size-full rounded-xl border border-dashed bg-muted/30 transition-opacity", dim && "opacity-40")}
      style={{ borderColor: toneVar(n.tone) }}
    >
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      <div className="flex items-center gap-2 px-4 pt-2.5 text-xs">
        <span className="size-2 rounded-full" style={{ background: toneVar(n.tone) }} />
        <span className="truncate font-medium text-heading">{n.title}</span>
        <span className="ml-auto shrink-0 font-mono text-muted-foreground">
          {done}/{total}
        </span>
      </div>
      <Handle type="source" position={Position.Right} className="!opacity-0" />
    </div>
  );
});

const nodeTypes = { ticket: TicketCard, epic: EpicBox };
const TONES: Tone[] = ["queued", "working", "waiting", "done", "failed", "cancelled"];

/** The narrow-screen graph: tickets grouped by how many blockers deep they are. */
function DepthList({ nodes, edges, onPick }: { nodes: GraphNode[]; edges: Graph["edges"]; onPick: (id: string) => void }) {
  const d = depths(nodes, edges);
  const groups = new Map<number, GraphNode[]>();
  for (const n of nodes.filter((x) => x.type !== "epic")) groups.set(d.get(n.id) ?? 0, [...(groups.get(d.get(n.id) ?? 0) ?? []), n]);
  return (
    <div className="flex flex-col gap-4">
      {[...groups.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([k, list]) => (
          <div key={k}>
            <div className="plot-label mb-1.5 text-muted-foreground">
              {k === 0 ? "Nothing blocks these" : `${k} blocker${k > 1 ? "s" : ""} deep`}
            </div>
            <div className="flex flex-col gap-1.5">
              {list.map((n) => (
                <button
                  type="button"
                  key={n.id}
                  onClick={() => onPick(n.id)}
                  className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-2 text-left text-sm"
                  style={{ borderLeft: `3px solid ${toneVar(n.tone)}` }}
                >
                  <span className="min-w-0 flex-1 truncate text-heading">{n.title}</span>
                  <span className="shrink-0 font-mono text-[0.65rem] text-muted-foreground">
                    {n.ready ? "ready" : TONE_LABEL[n.tone].toLowerCase()}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))}
    </div>
  );
}

function Detail({ n, onClose, onOpenWorker }: { n: GraphNode; onClose: () => void; onOpenWorker?: (id: string) => void }) {
  return (
    <div className="mt-3 rounded-lg border bg-card p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-mono text-xs text-muted-foreground">
            {n.id} · {n.role}
            {n.repo ? ` · ${n.repo}` : ""}
          </div>
          <div className="mt-0.5 font-heading text-heading">{n.title}</div>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close">
          <XIcon />
        </Button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Badge style={{ color: toneVar(n.tone), borderColor: toneVar(n.tone) }} variant="outline">
          {TONE_LABEL[n.tone]}
        </Badge>
        <Badge variant="outline">{n.status}</Badge>
        {n.ready ? <Badge>ready: starts next</Badge> : null}
        {n.worker ? (
          <Badge variant="outline">
            <RouteIcon /> {n.worker.route ?? "?"} · {since(n.worker.started)}
            {n.worker.machine && n.worker.machine !== "local" ? ` on ${n.worker.machine}` : ""}
          </Badge>
        ) : null}
        {n.attempts ? (
          <Badge variant="destructive">
            {n.attempts} failed attempt{n.attempts > 1 ? "s" : ""}
          </Badge>
        ) : null}
      </div>
      {n.error ? <p className="mt-2 line-clamp-3 font-mono text-xs text-muted-foreground">{n.error}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {n.worker && onOpenWorker ? (
          <Button size="sm" onClick={() => onOpenWorker(n.id)}>
            Its worker, live
          </Button>
        ) : null}
        <Button size="sm" variant={n.worker && onOpenWorker ? "outline" : "default"} asChild>
          <a href={href("ticket", n.id)}>Open the ticket</a>
        </Button>
        {n.pr ? (
          <Button size="sm" variant="outline" asChild>
            <a href={n.pr.url} target="_blank" rel="noreferrer">
              <GitPullRequestIcon /> {n.pr.key}
              {n.pr.rounds ? ` · ${n.pr.rounds} round${n.pr.rounds > 1 ? "s" : ""}` : ""} <ExternalLinkIcon />
            </a>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

type Outside = {
  /** A ticket lit from outside the graph (a member's chip hovered): its chain lights as if hovered here. */ focus?: string | null;
  /** Opens a running ticket's worker panel: clicking a running card, or its detail's button. */ onOpenWorker?: (id: string) => void;
};

function Flow({ graph, height, focus: outside, onOpenWorker }: { graph: Graph; height: number } & Outside) {
  const { getNodes, getNodesBounds, setViewport } = useReactFlow();
  const [tones, setTones] = useState<Set<Tone>>(new Set(TONES));
  const [q, setQ] = useState("");
  const [hideOld, setHideOld] = useState(false);
  const [critical, setCritical] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 767px)").matches);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => {
      clearInterval(t);
      mq.removeEventListener("change", on);
    };
  }, []);

  // What's shown: the filters, then epics that still hold something (or match themselves).
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const week = Date.now() - 7 * 86_400_000;
    const keep = graph.nodes.filter(
      (n) =>
        tones.has(n.tone) &&
        (!hideOld || n.tone === "queued" || n.tone === "working" || n.tone === "waiting" || n.tone === "failed" || n.updated >= week) &&
        (!needle || n.title.toLowerCase().includes(needle) || n.id.includes(needle)),
    );
    const ids = new Set(keep.map((n) => n.id));
    const parents = new Set(keep.map((n) => n.epic).filter(Boolean) as string[]);
    for (const n of graph.nodes) {
      if (n.type === "epic" && parents.has(n.id) && !ids.has(n.id)) {
        keep.push(n);
        ids.add(n.id);
      }
    }
    return keep;
  }, [graph.nodes, tones, q, hideOld]);
  const shownIds = useMemo(() => new Set(shown.map((n) => n.id)), [shown]);
  const edges = useMemo(() => graph.edges.filter((e) => shownIds.has(e.src) && shownIds.has(e.dst)), [graph.edges, shownIds]);

  // Layout when the shape changes (tickets or edges in or out), not when a colour does.
  const shape = useMemo(
    () =>
      `${[...shownIds].sort().join(",")}|${edges
        .map((e) => `${e.src}>${e.dst}:${e.kind}`)
        .sort()
        .join(",")}|${shown
        .map((n) => `${n.id}^${n.epic ?? ""}`)
        .sort()
        .join(",")}`,
    [shownIds, edges, shown],
  );
  const [placed, setPlaced] = useState<{ shape: string; at: Map<string, Placed> } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: layout only follows the shape
  useEffect(() => {
    if (narrow) return;
    let live = true;
    layout(shown, edges).then(
      (at) => live && setPlaced({ shape, at }),
      () => {},
    );
    return () => void (live = false);
  }, [shape, narrow]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: fit once per new layout
  useEffect(() => {
    // Fit it all if that stays readable; otherwise start at the top left, where chains begin, at a readable zoom.
    if (!placed) return;
    requestAnimationFrame(() => {
      const b = getNodesBounds(getNodes());
      const box = document.querySelector(".react-flow")?.getBoundingClientRect();
      if (!box || !b.width) return;
      const pad = 16;
      const zoom = Math.max(0.6, Math.min(1, (box.width - 2 * pad) / b.width, (box.height - 2 * pad) / b.height));
      const fits = b.width * zoom <= box.width - 2 * pad && b.height * zoom <= box.height - 2 * pad;
      setViewport(
        {
          zoom,
          x: fits ? (box.width - b.width * zoom) / 2 - b.x * zoom : pad - b.x * zoom,
          y: fits ? (box.height - b.height * zoom) / 2 - b.y * zoom : pad - b.y * zoom,
        },
        { duration: 200 },
      );
    });
  }, [placed?.shape]);

  const focus = picked ?? hover ?? (outside && graph.nodes.some((n) => n.id === outside) ? outside : null);
  const lit = useMemo(() => (focus ? chain(focus, edges) : null), [focus, edges]);
  const crit = useMemo(() => (critical ? new Set(criticalPath(shown, edges)) : null), [critical, shown, edges]);
  const box = useMemo(() => boxes(shown), [shown]);

  const rfNodes = useMemo((): Node[] => {
    if (!placed) return [];
    const kids = (id: string) => shown.filter((n) => n.epic === id && n.type !== "epic");
    const out: Node[] = [];
    // Parents before children, as React Flow needs.
    const order = [...shown].sort((a, b) => depthIn(a, placed.at) - depthIn(b, placed.at));
    for (const n of order) {
      const p = placed.at.get(n.id);
      if (!p) continue;
      const look: Look = { dim: !!lit && !lit.has(n.id) && !box.has(n.id), lit: !!lit?.has(n.id), critical: !!crit?.has(n.id), now };
      if (box.has(n.id)) {
        const k = kids(n.id);
        out.push({
          id: n.id,
          type: "epic",
          position: { x: p.x, y: p.y },
          width: p.w,
          height: p.h,
          style: { width: p.w, height: p.h },
          ...(p.parent ? { parentId: p.parent } : {}),
          data: { n, done: k.filter((x) => x.tone === "done").length, total: k.length, ...look },
          selectable: false,
          zIndex: -1,
        });
      } else
        out.push({
          id: n.id,
          type: "ticket",
          position: { x: p.x, y: p.y },
          width: NODE_W,
          height: NODE_H,
          ...(p.parent ? { parentId: p.parent } : {}),
          data: { n, ...look },
        });
    }
    return out;
  }, [placed, shown, lit, crit, box, now]);

  const rfEdges = useMemo(
    (): Edge[] =>
      edges
        .filter((e) => !(e.kind === "parent_of" && box.has(e.src)))
        .map((e) => {
          const on = lit ? lit.has(e.src) && lit.has(e.dst) : crit ? crit.has(e.src) && crit.has(e.dst) : false;
          const color = crit?.has(e.src) && crit.has(e.dst) ? "var(--color-status-failed)" : on ? "var(--ring)" : "var(--muted-foreground)";
          return {
            id: `${e.src}>${e.dst}:${e.kind}`,
            source: e.src,
            target: e.dst,
            zIndex: 1,
            style: {
              stroke: color,
              strokeWidth: on ? 2 : 1.25,
              strokeDasharray: e.kind === "parent_of" ? "5 4" : undefined,
              opacity: lit && !on ? 0.2 : 0.85,
            },
            markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
          };
        }),
    [edges, box, lit, crit],
  );

  const pickedNode = picked ? graph.nodes.find((n) => n.id === picked) : undefined;
  const toggle = (t: Tone) =>
    setTones((s) => {
      const n = new Set(s);
      if (n.has(t)) n.delete(t);
      else n.add(t);
      return n.size ? n : new Set(TONES);
    });
  const count = (t: Tone) => graph.nodes.filter((n) => n.tone === t && n.type !== "epic").length;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a ticket" className="h-8 w-48 pl-8 text-sm" />
        </div>
        <div className="flex flex-wrap gap-1">
          {TONES.filter((t) => count(t)).map((t) => (
            <button
              type="button"
              key={t}
              onClick={() => toggle(t)}
              aria-pressed={tones.has(t)}
              className={cn(
                "flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors",
                tones.has(t) ? "bg-card text-foreground" : "bg-transparent text-muted-foreground line-through opacity-60",
              )}
            >
              <span className="size-2 rounded-full" style={{ background: toneVar(t) }} />
              {TONE_LABEL[t]} <span className="font-mono text-muted-foreground">{count(t)}</span>
            </button>
          ))}
        </div>
        <div className="ml-auto flex gap-1">
          <Button
            size="sm"
            variant={hideOld ? "default" : "outline"}
            onClick={() => setHideOld((v) => !v)}
            title="Hide what finished more than 7 days ago"
          >
            Hide done &gt; 7d
          </Button>
          <Button
            size="sm"
            variant={critical ? "default" : "outline"}
            onClick={() => setCritical((v) => !v)}
            title="The longest chain of unfinished tickets: it limits when this work can finish"
          >
            Critical path
          </Button>
        </div>
      </div>
      {narrow ? (
        <DepthList
          nodes={shown}
          edges={edges}
          onPick={(id) => {
            setPicked(id);
            if (onOpenWorker && graph.nodes.find((x) => x.id === id)?.worker) onOpenWorker(id);
          }}
        />
      ) : (
        <div className="overflow-hidden rounded-lg border bg-background" style={{ height }}>
          {placed ? (
            <ReactFlow
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={nodeTypes}
              minZoom={0.15}
              maxZoom={1.6}
              proOptions={{ hideAttribution: true }}
              nodesConnectable={false}
              edgesFocusable={false}
              onlyRenderVisibleElements
              onNodeMouseEnter={(_, n) => n.type === "ticket" && setHover(n.id)}
              onNodeMouseLeave={() => setHover(null)}
              onNodeClick={(_, n) => {
                if (n.type !== "ticket") return;
                setPicked((p) => (p === n.id ? null : n.id));
                if (onOpenWorker && graph.nodes.find((x) => x.id === n.id)?.worker) onOpenWorker(n.id);
              }}
              onNodeDoubleClick={(_, n) => navigate(href("ticket", n.id))}
              onPaneClick={() => setPicked(null)}
            >
              <Background gap={24} size={1} color="var(--border)" />
              <Controls showInteractive={false} position="bottom-right" />
            </ReactFlow>
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Laying out {shown.length} tickets…</div>
          )}
        </div>
      )}
      {pickedNode ? <Detail n={pickedNode} onClose={() => setPicked(null)} onOpenWorker={onOpenWorker} /> : null}
      {graph.hiddenDone ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {graph.hiddenDone} ticket{graph.hiddenDone > 1 ? "s" : ""} done more than a week ago aren't shown.
        </p>
      ) : null}
    </div>
  );
}

function depthIn(n: GraphNode, at: Map<string, Placed>): number {
  let d = 0;
  for (let p = at.get(n.id)?.parent; p; p = at.get(p)?.parent) d++;
  return d;
}

export default function WorkGraph({ graph, height = 560, focus, onOpenWorker }: { graph: Graph; height?: number } & Outside) {
  return (
    <ReactFlowProvider>
      <Flow graph={graph} height={height} focus={focus} onOpenWorker={onOpenWorker} />
    </ReactFlowProvider>
  );
}
