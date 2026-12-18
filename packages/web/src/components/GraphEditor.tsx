// Editing a workflow on the canvas (docs/plans/workflow-language.md, "The editor"). Every change is one of the
// operations `radar flow edit` takes: adding a node from the palette, dragging an outcome onto the node it starts (or an
// end), dragging an output onto an input where its type fits, setting a param in the inspector, disconnecting an edge,
// removing a node. The server applies the pending operations to the version it started from and checks the result
// (POST /api/flows/apply) after each, so what's drawn, its problems and its handles are what a save would keep; Save
// sends the operations with why, as a new version.
import "@xyflow/react/dist/style.css";
import {
  Background,
  type Connection,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
} from "@xyflow/react";
import { Trash2Icon, Undo2Icon, XIcon } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { doesText, typeName } from "@/components/NodesGraph";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { api, useApi, type WfDoc, type WfFlow, type WfNode, type WfProblem } from "@/lib/api";
import { edgesOf, NODE_H, NODE_W, nodesLayout, nodesOf, PILL_H, PILL_W, type Placed, portOf } from "@/lib/flow";
import { cn } from "@/lib/utils";

/** One operation, as `radar flow edit --ops` takes it. */
export type Op = Record<string, unknown> & { op: string };
type Port = { name: string; type: string; required?: boolean };
type Ports = { outcomes: string[]; inputs: Port[]; outputs: Port[]; open: boolean; trigger: boolean; scope: string | null };
const NO_PORTS: Ports = { outcomes: [], inputs: [], outputs: [], open: false, trigger: false, scope: null };
type Applied = {
  ok: boolean;
  error?: string;
  from?: number;
  latest?: number;
  doc?: WfDoc;
  did?: string[];
  problems?: WfProblem[];
  ports?: Record<string, Ports>;
};
type TypeInfo = {
  type: string;
  id: string;
  title: string;
  summary: string;
  category: string;
  keywords: string[];
  params: Schema;
  declares: { outputs?: boolean; outcomes?: boolean };
  trigger: { manual: boolean } | null;
  examples: { about: string; node: WfNode }[];
};
type Schema = {
  type?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  description?: string;
  enum?: unknown[];
  anyOf?: Schema[];
  const?: unknown;
  items?: Schema;
};

/** Whether a value of type `from` may go where `to` is wanted: src/nodes/types.ts `assignable`, the same rules. */
export function assignable(from: string, to: string): boolean {
  if (from === to || from === "any" || to === "any" || to === "json") return true;
  if (to === "text" && (from === "number" || from === "bool")) return true;
  return to === "list" && from === "text";
}

/** A fresh id for a node of a type: its short name, numbered past those taken. */
function freshId(doc: WfDoc, type: string): string {
  const taken = new Set(nodesOf(doc.nodes).map((x) => x.id));
  const base =
    typeName(type)
      .split("/")
      .pop()
      ?.replace(/[^a-z0-9-]/g, "-") || "node";
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

type EditData = { id: string; n: WfNode; ports: Ports; problems: WfProblem[]; selected: boolean };

const handleCls = "!size-2.5 !border !border-background";

/** A node with its handles: where it starts on the left, its outcomes down the right, its inputs along the top and its
 *  outputs along the bottom, each named in its tooltip. */
const EditCard = memo(function EditCard({ data }: NodeProps<Node<EditData, "card">>) {
  const { id, n, ports, problems, selected } = data;
  const error = problems.some((p) => p.level === "error");
  const spread = (i: number, k: number) => `${((i + 1) / (k + 1)) * 100}%`;
  return (
    <div
      className={cn("relative flex flex-col rounded-lg border-[1.5px] bg-card px-3 py-2 text-left", selected && "ring-2 ring-primary")}
      style={{
        width: NODE_W,
        height: NODE_H,
        borderColor: error ? "var(--destructive)" : problems.length ? "rgb(217 119 6)" : "var(--border)",
      }}
      title={problems.map((x) => `${x.level}: ${x.message}${x.fix ? ` (${x.fix})` : ""}`).join("\n") || undefined}
    >
      {ports.trigger ? null : (
        <Handle id="after" type="target" position={Position.Left} className={cn(handleCls, "!bg-primary")} title="starts after" />
      )}
      {[...ports.inputs, ...(ports.open ? [{ name: "+", type: "any" }] : [])].map((p, i, all) => (
        <Handle
          key={`in:${p.name}`}
          id={`in:${p.name}`}
          type="target"
          position={Position.Top}
          style={{ left: spread(i, all.length) }}
          className={cn(handleCls, "!bg-sky-500")}
          title={
            p.name === "+"
              ? "a new input, named for the output dropped here"
              : `input ${p.name}: ${p.type}${"required" in p && p.required ? " (needed)" : ""}`
          }
        />
      ))}
      <div className="flex items-center gap-1.5 font-mono text-[0.68rem] text-muted-foreground">
        <span className="truncate">{id}</span>
        <span className="ml-auto shrink-0">{typeName(n.type)}</span>
      </div>
      <div className="mt-0.5 truncate text-[0.85rem] font-medium text-heading">{doesText(n)}</div>
      <div className="mt-auto truncate font-mono text-[0.62rem] text-muted-foreground">{ports.outcomes.join(" · ")}</div>
      {ports.outputs.map((p, i) => (
        <Handle
          key={`out:${p.name}`}
          id={`out:${p.name}`}
          type="source"
          position={Position.Bottom}
          style={{ left: spread(i, ports.outputs.length) }}
          className={cn(handleCls, "!bg-sky-500")}
          title={`output ${p.name}: ${p.type}`}
        />
      ))}
      {ports.outcomes.map((o, i) => (
        <Handle
          key={`oc:${o}`}
          id={`oc:${o}`}
          type="source"
          position={Position.Right}
          style={{ top: spread(i, ports.outcomes.length) }}
          className={cn(handleCls, "!bg-primary")}
          title={`when it ends by ${o}`}
        />
      ))}
    </div>
  );
});

const EditScope = memo(function EditScope({ data }: NodeProps<Node<EditData & { w: number; h: number }, "scope">>) {
  const { id, n, ports, w, h, selected } = data;
  return (
    <div
      className={cn("relative rounded-xl border-[1.5px] border-dashed bg-muted/30", selected && "ring-2 ring-primary")}
      style={{ width: w, height: h, borderColor: "var(--primary)" }}
    >
      <Handle id="after" type="target" position={Position.Left} className={cn(handleCls, "!bg-primary")} />
      <div className="px-3 pt-2 font-mono text-[0.7rem] text-muted-foreground">
        <span className="text-heading">{id}</span> {typeName(n.type)}
      </div>
      {ports.outcomes.map((o, i) => (
        <Handle
          key={`oc:${o}`}
          id={`oc:${o}`}
          type="source"
          position={Position.Right}
          style={{ top: `${((i + 1) / (ports.outcomes.length + 1)) * 100}%` }}
          className={cn(handleCls, "!bg-primary")}
          title={`when it ends by ${o}`}
        />
      ))}
    </div>
  );
});

const EndPill = memo(function EndPill({ data }: NodeProps<Node<{ label: string }, "end">>) {
  return (
    <div
      className="flex items-center justify-center rounded-full border border-dashed bg-muted px-3 font-mono text-[0.75rem] text-muted-foreground"
      style={{ width: PILL_W, height: PILL_H }}
    >
      <Handle id="after" type="target" position={Position.Left} className={cn(handleCls, "!bg-primary")} />
      {data.label}
    </div>
  );
});

const editTypes = { card: EditCard, scope: EditScope, end: EndPill };

/** The params form: a field per property its type's schema has, by kind; anything else as JSON. */
function ParamsForm({ id, n, schema, onSet }: { id: string; n: WfNode; schema: Schema; onSet: (path: string, value: unknown) => void }) {
  const props = Object.entries(schema.properties ?? {});
  if (!props.length) return <p className="text-xs text-muted-foreground">No settings.</p>;
  return (
    <div className="space-y-2">
      {props.map(([k, s]) => {
        const v = n.params?.[k];
        const options = s.enum ?? s.anyOf?.flatMap((x) => (x.const !== undefined ? [x.const] : []));
        const label = (
          <Label htmlFor={`p-${id}-${k}`} className="font-mono text-xs" title={s.description}>
            {k}
            {schema.required?.includes(k) ? " *" : ""}
          </Label>
        );
        const set = (raw: unknown) => onSet(`${id}.params.${k}`, raw === "" ? null : raw);
        if (options?.length)
          return (
            <div key={k}>
              {label}
              <select
                id={`p-${id}-${k}`}
                className="mt-1 w-full rounded-md border bg-background px-2 py-1 text-sm"
                value={v === undefined ? "" : String(v)}
                onChange={(e) => set(e.target.value)}
              >
                <option value="">(none)</option>
                {options.map((o) => (
                  <option key={String(o)} value={String(o)}>
                    {String(o)}
                  </option>
                ))}
              </select>
            </div>
          );
        if (s.type === "boolean")
          return (
            <label key={k} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={v === true} onChange={(e) => set(e.target.checked)} />{" "}
              <span className="font-mono text-xs">{k}</span>
            </label>
          );
        if (s.type === "string" || s.type === "number" || s.type === "integer")
          return (
            <div key={k}>
              {label}
              <Input
                id={`p-${id}-${k}`}
                key={`${k}:${String(v ?? "")}`}
                defaultValue={v === undefined || v === null ? "" : String(v)}
                placeholder={s.description}
                className="mt-1 h-8 text-sm"
                onBlur={(e) => {
                  const raw = e.target.value;
                  if (raw === (v === undefined || v === null ? "" : String(v))) return;
                  set(s.type === "string" ? raw : raw === "" ? "" : Number(raw));
                }}
              />
            </div>
          );
        return (
          <div key={k}>
            {label}
            <Textarea
              id={`p-${id}-${k}`}
              key={`${k}:${JSON.stringify(v ?? null)}`}
              defaultValue={v === undefined ? "" : JSON.stringify(v, null, 1)}
              placeholder={s.description ?? "JSON"}
              spellCheck={false}
              className="mt-1 min-h-16 font-mono text-xs"
              onBlur={(e) => {
                const raw = e.target.value.trim();
                if (raw === (v === undefined ? "" : JSON.stringify(v, null, 1).trim())) return;
                try {
                  set(raw ? JSON.parse(raw) : "");
                } catch {
                  e.target.setCustomValidity("not JSON");
                  e.target.reportValidity();
                }
              }}
            />
          </div>
        );
      })}
    </div>
  );
}

export default function GraphEditor({ flow, onDone }: { flow: WfFlow; onDone: () => void }) {
  const types = useApi<{ types: TypeInfo[] }>("/api/flows/types");
  const [ops, setOps] = useState<Op[]>([]);
  const [now, setNow] = useState<Applied | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [edge, setEdge] = useState<{ source: string; target: string; outcomes: string[] } | null>(null);
  const [query, setQuery] = useState("");
  const [why, setWhy] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [draft, setDraft] = useState(false);
  const [saving, setSaving] = useState(false);
  const [laid, setLaid] = useState<{ key: string; at: Map<string, Placed> } | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const o = new ResizeObserver(([e]) => e && setWidth(e.contentRect.width));
    o.observe(el);
    return () => o.disconnect();
  }, []);

  // The pending operations, applied and checked by the server each time they change.
  useEffect(() => {
    let live = true;
    api<Applied>("/api/flows/apply", { method: "POST", body: { name: flow.name, ops } })
      .then((r) => {
        if (!live) return;
        if (r.ok) {
          setNow(r);
          setFailed(null);
        } else {
          setFailed(r.error ?? "that change can't apply");
          setOps((o) => o.slice(0, -1));
        }
      })
      .catch((e: Error) => live && setFailed(e.message));
    return () => {
      live = false;
    };
  }, [ops, flow.name]);

  const doc = now?.doc ?? null;
  const ports = now?.ports ?? {};
  const shape = doc
    ? JSON.stringify([nodesOf(doc.nodes).map((x) => [x.id, x.scope, Object.keys(x.node.exits ?? {})]), Object.keys(doc.ends)])
    : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: lay out again only when the shape changes
  useEffect(() => {
    if (!doc) return;
    let live = true;
    nodesLayout(doc).then((at) => live && setLaid({ key: shape, at }));
    return () => {
      live = false;
    };
  }, [shape]);

  const add = (o: Op) => setOps((x) => [...x, o]);
  const set = (path: string, value: unknown) => add({ op: "set", path, value });

  const { nodes, edges } = useMemo(() => {
    if (!doc || laid?.key !== shape) return { nodes: [] as Node[], edges: [] as Edge[] };
    const pos = (id: string) => laid.at.get(id) ?? { x: 0, y: 0, w: NODE_W, h: NODE_H };
    const problemsOf = (id: string) =>
      (now?.problems ?? []).filter((p) => p.path === `nodes.${id}` || p.path.includes(`.${id}.`) || p.path.endsWith(`.${id}`));
    const out: Node[] = [];
    for (const { id, node, scope } of nodesOf(doc.nodes)) {
      const p = pos(id);
      const data = { id, n: node, ports: ports[id] ?? NO_PORTS, problems: problemsOf(id), selected: picked === id };
      const base = { id, position: { x: p.x, y: p.y }, ...(scope ? { parentId: scope, extent: "parent" as const } : {}) };
      out.push(node.nodes ? { ...base, type: "scope", data: { ...data, w: p.w, h: p.h }, zIndex: -1 } : { ...base, type: "card", data });
      for (const x of Object.keys(node.exits ?? {})) {
        const xp = pos(`exit:${id}:${x}`);
        out.push({
          id: `exit:${id}:${x}`,
          type: "end",
          parentId: id,
          extent: "parent",
          position: { x: xp.x, y: xp.y },
          data: { label: `↦ ${x}` },
        });
      }
    }
    for (const e of Object.keys(doc.ends)) {
      const p = pos(`end:${e}`);
      out.push({ id: `end:${e}`, type: "end", position: { x: p.x, y: p.y }, data: { label: e } });
    }
    const ids = new Set(out.map((x) => x.id));
    const control: Edge[] = edgesOf(doc)
      .filter((e) => ids.has(e.source) && ids.has(e.target))
      .map((e) => ({
        id: `c:${e.source}->${e.target}`,
        source: e.source,
        target: e.target,
        sourceHandle: `oc:${e.outcomes[0]}`,
        targetHandle: "after",
        label: e.outcomes.join(" / "),
        labelStyle: { fontSize: 11, fontFamily: "var(--font-mono)", fill: "var(--foreground)" },
        labelBgStyle: { fill: "var(--background)" },
        markerEnd: { type: MarkerType.ArrowClosed },
        data: e,
        style: edge?.source === e.source && edge.target === e.target ? { stroke: "var(--destructive)", strokeWidth: 2 } : {},
      }));
    const data: Edge[] = nodesOf(doc.nodes).flatMap(({ id, node }) =>
      Object.entries(node.inputs ?? {}).flatMap(([input, b]) => {
        const from = typeof b === "object" && b && "from" in b ? portOf(String((b as { from: string }).from)) : null;
        if (!from || !ids.has(from.node)) return [];
        return [
          {
            id: `d:${from.node}.${from.port}->${id}.${input}`,
            source: from.node,
            target: id,
            sourceHandle: `out:${from.port}`,
            targetHandle: `in:${input}`,
            style: { strokeDasharray: "4 3", stroke: "rgb(14 165 233)" },
            selectable: false,
          },
        ];
      }),
    );
    return { nodes: out, edges: [...control, ...data] };
  }, [doc, laid, shape, ports, now, picked, edge]);

  /** A connection the types allow: an outcome onto a node that isn't a trigger (or an end), an output onto an input
   *  of a type it fits. */
  const allowed = (c: Connection | Edge): boolean => {
    const sh = c.sourceHandle ?? "";
    const th = c.targetHandle ?? "";
    if (!c.source || !c.target || c.source === c.target) return false;
    if (sh.startsWith("oc:")) return th === "after";
    if (sh.startsWith("out:") && th.startsWith("in:")) {
      const out = ports[c.source]?.outputs.find((p) => p.name === sh.slice(4));
      if (th === "in:+")
        return Boolean(
          out && ports[c.target]?.open && !(doc && nodesOf(doc.nodes).find((x) => x.id === c.target)?.node.inputs?.[out.name]),
        );
      const inp = ports[c.target]?.inputs.find((p) => p.name === th.slice(3));
      return Boolean(out && inp && assignable(out.type, inp.type));
    }
    return false;
  };

  const connect = (c: Connection) => {
    if (!allowed(c)) return;
    const sh = c.sourceHandle as string;
    const th = c.targetHandle as string;
    if (sh.startsWith("out:")) {
      const name = th === "in:+" ? sh.slice(4) : th.slice(3);
      return set(`${c.target}.inputs.${name}`, { from: `${c.source}.${sh.slice(4)}` });
    }
    const from = `${c.source}.${sh.slice(3)}`;
    if (c.target.startsWith("end:")) return add({ op: "end", from, end: c.target.slice(4) });
    if (c.target.startsWith("exit:")) return add({ op: "end", from, end: c.target.split(":")[2] as string });
    add({ op: "connect", from, to: c.target });
  };

  const catalog = (types.data?.types ?? []).filter(
    (t) => !query || `${t.type} ${t.title} ${t.summary} ${t.keywords.join(" ")}`.toLowerCase().includes(query.toLowerCase()),
  );
  const byCategory = Object.entries(
    catalog.reduce<Record<string, TypeInfo[]>>((m, t) => {
      (m[t.category] ??= []).push(t);
      return m;
    }, {}),
  );

  const sel = picked && doc ? nodesOf(doc.nodes).find((x) => x.id === picked) : null;

  const addType = (t: TypeInfo) => {
    if (!doc) return;
    const id = freshId(doc, t.id);
    const example = t.examples[0]?.node;
    const { after: _after, inputs: _inputs, ...shape } = example ?? { type: t.type };
    const into = sel?.node.nodes ? sel.id : sel?.scope || undefined;
    add({ op: "add", id, node: { ...shape, type: t.type }, ...(into ? { in: into } : {}) });
    setPicked(id);
  };

  const selType = sel ? types.data?.types.find((t) => t.type === sel.node.type) : null;
  const errors = (now?.problems ?? []).filter((p) => p.level === "error");
  // As tall as the graph is at the zoom that fits its width (never above 1), within bounds.
  const extent = [...(laid?.at.values() ?? [])].reduce((m, p) => ({ w: Math.max(m.w, p.x + p.w), h: Math.max(m.h, p.y + p.h) }), {
    w: 1,
    h: 1,
  });
  const height = Math.round(Math.max(340, Math.min(640, Math.min(1, (width - 40) / extent.w) * extent.h + 90)));

  const save = async () => {
    setSaving(true);
    try {
      const r = await api<{ ok: boolean; error?: string; version?: number }>(`/api/flows/${encodeURIComponent(flow.name)}/edit`, {
        method: "POST",
        body: { ops, why, ...(hypothesis.trim() ? { hypothesis } : {}), base: flow.latest, draft },
      });
      if (r.ok) onDone();
      else setFailed(r.error ?? "not saved");
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="mb-3 space-y-2 rounded-lg border border-dashed p-3" aria-label="Workflow editor">
      <p className="text-sm text-muted-foreground">
        Editing <span className="font-mono">{flow.name}</span> v{now?.from ?? "…"}. Drag from an outcome (right) to the node it starts or an
        end; from an output (bottom, blue) to an input (top) where its type fits. Pick a node to change it; pick an edge to remove it.
        Nothing is saved until you save.
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a node type" className="h-8 w-44 text-sm" />
        {byCategory.map(([cat, ts]) => (
          <span key={cat} className="flex flex-wrap items-center gap-1">
            <span className="text-[0.68rem] font-medium uppercase tracking-wide text-muted-foreground">{cat}</span>
            {ts.map((t) => (
              <button
                type="button"
                key={t.type}
                onClick={() => addType(t)}
                className="rounded-md border px-1.5 py-0.5 font-mono text-xs hover:bg-muted"
                title={`${t.title}: ${t.summary}`}
              >
                + {typeName(t.type)}
              </button>
            ))}
          </span>
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div ref={canvas} className="rounded-xl border bg-background" style={{ height }}>
          <ReactFlow
            key={laid?.key === shape ? shape : "laying-out"}
            nodes={nodes}
            edges={edges}
            nodeTypes={editTypes}
            fitView
            fitViewOptions={{ minZoom: 0.35, maxZoom: 1, padding: 0.08 }}
            minZoom={0.2}
            nodesDraggable={false}
            nodesConnectable
            isValidConnection={allowed}
            onConnect={connect}
            onNodeClick={(_e, n) => {
              setEdge(null);
              if (n.type === "card" || n.type === "scope") setPicked(n.id);
            }}
            onEdgeClick={(_e, e) => {
              if (!e.id.startsWith("c:")) return;
              setPicked(null);
              setEdge(e.data as { source: string; target: string; outcomes: string[] });
            }}
            onPaneClick={() => {
              setPicked(null);
              setEdge(null);
            }}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={24} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        <div className="space-y-3 overflow-auto text-sm" style={{ maxHeight: height }}>
          {edge ? (
            <div className="space-y-2">
              <div className="font-mono text-xs">
                {edge.outcomes.map((o) => `${edge.source}.${o}`).join(", ")} → {edge.target}
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  for (const o of edge.outcomes)
                    add(
                      edge.target.startsWith("end:")
                        ? { op: "unend", from: `${edge.source}.${o}`, end: edge.target.slice(4) }
                        : edge.target.startsWith("exit:")
                          ? { op: "unend", from: `${edge.source}.${o}`, end: edge.target.split(":")[2] as string }
                          : { op: "disconnect", from: `${edge.source}.${o}`, to: edge.target },
                    );
                  setEdge(null);
                }}
              >
                <XIcon /> Remove this edge
              </Button>
            </div>
          ) : sel ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="font-mono text-sm text-heading">{sel.id}</span>
                <span className="font-mono text-xs text-muted-foreground">{sel.node.type}</span>
              </div>
              {selType ? <p className="text-xs text-muted-foreground">{selType.summary}</p> : null}
              <div>
                <Label htmlFor="node-title" className="text-xs">
                  Label on the graph
                </Label>
                <Input
                  id="node-title"
                  key={`title:${sel.node.title ?? ""}`}
                  defaultValue={sel.node.title ?? ""}
                  className="mt-1 h-8 text-sm"
                  onBlur={(e) => e.target.value !== (sel.node.title ?? "") && set(`${sel.id}.title`, e.target.value || null)}
                />
              </div>
              {selType ? <ParamsForm id={sel.id} n={sel.node} schema={selType.params} onSet={set} /> : null}
              {selType?.declares.outcomes ? (
                <div>
                  <Label htmlFor="node-outcomes" className="text-xs">
                    Results it chooses between
                  </Label>
                  <Input
                    id="node-outcomes"
                    key={`oc:${(sel.node.outcomes ?? []).join(",")}`}
                    defaultValue={(sel.node.outcomes ?? []).join(", ")}
                    placeholder="bug, question"
                    className="mt-1 h-8 font-mono text-sm"
                    onBlur={(e) => {
                      const v = e.target.value.split(/[\s,]+/).filter(Boolean);
                      if (v.join(",") !== (sel.node.outcomes ?? []).join(",")) set(`${sel.id}.outcomes`, v.length ? v : null);
                    }}
                  />
                </div>
              ) : null}
              <div>
                <Label htmlFor="node-timeout" className="text-xs">
                  Timeout
                </Label>
                <Input
                  id="node-timeout"
                  key={`to:${sel.node.policy?.timeout ?? ""}`}
                  defaultValue={sel.node.policy?.timeout ?? ""}
                  placeholder="30m, 6h, 2d"
                  className="mt-1 h-8 font-mono text-sm"
                  onBlur={(e) =>
                    e.target.value !== (sel.node.policy?.timeout ?? "") && set(`${sel.id}.policy.timeout`, e.target.value || null)
                  }
                />
              </div>
              {(sel.node.after ?? []).length ? (
                <div>
                  <div className="text-xs font-medium">Starts after</div>
                  {(sel.node.after ?? []).map((a) => (
                    <div key={a} className="flex items-center gap-1 font-mono text-xs">
                      {a}
                      <button
                        type="button"
                        aria-label={`Stop starting after ${a}`}
                        className="text-muted-foreground hover:text-destructive"
                        onClick={() => add({ op: "disconnect", from: a, to: sel.id })}
                      >
                        <XIcon className="size-3" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  add({ op: "remove", id: sel.id });
                  setPicked(null);
                }}
              >
                <Trash2Icon /> Remove {sel.id}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              Pick a node or an edge, or add a node from the types above (into the picked group or loop, if one is).
            </p>
          )}
          {now?.did?.length ? (
            <div>
              <div className="flex items-center justify-between text-xs font-medium">
                Changes ({now.did.length})
                <Button size="sm" variant="ghost" onClick={() => setOps((o) => o.slice(0, -1))} aria-label="Undo the last change">
                  <Undo2Icon />
                </Button>
              </div>
              <ol className="list-decimal pl-4 text-xs text-muted-foreground">
                {now.did.map((d, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the changes are a list in order
                  <li key={i}>{d}</li>
                ))}
              </ol>
            </div>
          ) : null}
          {now?.problems?.length ? (
            <ul className="space-y-1 text-xs">
              {now.problems.map((p) => (
                <li key={`${p.path}:${p.code}:${p.message}`} className={p.level === "error" ? "text-destructive" : "text-amber-600"}>
                  <span className="font-mono">{p.path}</span>: {p.message}
                  {p.fix ? <span className="text-muted-foreground"> ({p.fix})</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
      {failed ? <p className="text-sm text-destructive">{failed}</p> : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <Input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why (kept in its history)" />
        <Input value={hypothesis} onChange={(e) => setHypothesis(e.target.value)} placeholder="What you expect to change (optional)" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Save as a draft
        </label>
        <Button onClick={save} disabled={!ops.length || !why.trim() || errors.length > 0 || saving}>
          Save {ops.length ? `${ops.length} change${ops.length === 1 ? "" : "s"}` : ""}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        {errors.length ? <span className="text-xs text-destructive">Fix the errors to save.</span> : null}
      </div>
    </section>
  );
}
