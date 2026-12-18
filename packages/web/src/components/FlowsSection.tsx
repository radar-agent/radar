// The Flow page's workflows (the flows module; nothing at all without it): each workflow drawn as its nodes and the
// outcomes between them, with its goal and numbers, its triggers, what the checker says, its runs with where each is,
// and its versions. From here the person starts a run, writes or edits a workflow as JSON (checked before it's saved,
// and saved as a new version with why), makes a version live or rolls back, locks one, and stops or resumes a run: as
// `radar flow` does.
import { BracesIcon, HistoryIcon, LockIcon, LockOpenIcon, PencilIcon, PlayIcon, PlusIcon, WaypointsIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Empty, Skeleton } from "@/components/ui/misc";
import {
  api,
  useAction,
  useApi,
  type WfFlow,
  type WfMetricValue,
  type WfProblem,
  type WfRun,
  type WfSaved,
  type WfStarter,
  type WfVersion,
  type WfView,
} from "@/lib/api";
import { agoText, cn } from "@/lib/utils";

const NodesGraph = lazy(() => import("@/components/NodesGraph"));
const GraphEditor = lazy(() => import("@/components/GraphEditor"));

/** Where a run is, in words: the nodes it's at, or how it ended. */
function runWhere(r: WfRun): string {
  if (r.status === "ended") return `ended at ${r.end}`;
  if (r.status !== "running") return `${r.status}${r.why ? `: ${r.why}` : ""}`;
  const at = r.nodes.filter((n) => n.status === "running" && !n.run).map((n) => n.node);
  const inner = r.nodes.filter((n) => n.status === "running" && n.run).map((n) => `${n.node} (${n.run})`);
  return `at ${[...at, ...inner].join(", ") || "its start"}`;
}

const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);

/** A metric against its target: `fixed or answered 67% (target 80%)`. */
function metricText(m: WfMetricValue): string {
  const v = m.share ? pct(m.value) : m.value === null ? "–" : String(Math.round(m.value * 10) / 10);
  const goal =
    m.target !== undefined
      ? ` (target ${m.share ? pct(m.target) : m.target})`
      : m.limit !== undefined
        ? ` (limit ${m.share ? pct(m.limit) : m.limit})`
        : "";
  return `${m.name} ${v}${goal}`;
}

function Problems({ problems }: { problems: WfProblem[] }) {
  if (!problems.length) return null;
  return (
    <ul className="mb-2 space-y-0.5 text-sm">
      {problems.map((p) => (
        <li
          key={`${p.path}:${p.code}:${p.message}`}
          className={p.level === "error" ? "text-destructive" : "text-amber-600 dark:text-amber-400"}
        >
          <span className="font-mono text-xs">{p.path}</span> {p.message}
          {p.fix ? <span className="text-muted-foreground"> ({p.fix})</span> : null}
        </li>
      ))}
    </ul>
  );
}

const EXAMPLE = `{
  "radar": "workflow/1",
  "title": "What it does",
  "nodes": {
    "start": { "type": "core/start@1" },
    "look": {
      "type": "core/agent@1",
      "after": ["start.fired"],
      "params": { "title": "Look into {run.title}", "stage": "research" },
      "outcomes": ["yes", "no"]
    }
  },
  "ends": { "done": ["look.yes"], "dropped": ["look.no", "look.done", "look.cancelled", "look.timed-out"] }
}`;

/** Writing a workflow as JSON: a new one (with its name) or a new version of one, checked before it's saved. */
function Editor({ flow, onDone }: { flow: WfFlow | null; onDone: () => void }) {
  const [name, setName] = useState(flow?.name ?? "");
  const [text, setText] = useState(flow ? JSON.stringify(flow.doc, null, 2) : EXAMPLE);
  const [why, setWhy] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [removes, setRemoves] = useState("");
  const [draft, setDraft] = useState(false);
  const [found, setFound] = useState<{ problems: WfProblem[]; error?: string } | null>(null);
  const starters = useApi<{ starters: WfStarter[] }>(flow ? null : "/api/flows/starters");
  const [from, setFrom] = useState("");
  const picked = starters.data?.starters.find((s) => s.id === from) ?? null;
  const check = useAction(
    () => api<WfSaved>("/api/flows/check", { method: "POST", body: { doc: text, name } }),
    (r) =>
      r.ok
        ? `${(r.problems ?? []).filter((p) => p.level === "error").length ? "It has errors" : "It can be saved"}`
        : "It isn't a workflow yet",
  );
  const save = useAction(
    () =>
      api<WfSaved>(`/api/flows/${encodeURIComponent(name)}`, {
        method: "PATCH",
        body: {
          doc: text,
          why,
          ...(hypothesis.trim() ? { hypothesis } : {}),
          removes: removes.split(/[\s,]+/).filter(Boolean),
          ...(flow ? { base: flow.latest } : {}),
          draft,
        },
      }),
    (r) => (r.ok ? `Saved ${name} v${r.version}${r.live ? "" : " (a draft)"}` : "Not saved: see what's wrong below"),
  );
  return (
    <div className="mb-3 space-y-2 rounded-lg border border-dashed p-3">
      {flow ? (
        <p className="text-sm text-muted-foreground">
          A new version of <span className="font-mono">{flow.name}</span>. Runs under way keep the version they started with.
        </p>
      ) : (
        <div>
          <Label htmlFor="flow-name">Name</Label>
          <Input
            id="flow-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="report-to-fix"
            className="max-w-xs font-mono"
          />
          {starters.data?.starters.length ? (
            <div className="mt-2">
              <Label htmlFor="flow-from">Start from</Label>
              <select
                id="flow-from"
                className="mt-1 block w-full max-w-md rounded-md border bg-background px-2 py-1 text-sm"
                value={from}
                onChange={(e) => {
                  const s = starters.data?.starters.find((x) => x.id === e.target.value);
                  setFrom(e.target.value);
                  setText(s ? JSON.stringify(s.doc, null, 2) : EXAMPLE);
                  if (s && !name) setName(s.id);
                  setFound(null);
                }}
              >
                <option value="">A blank outline</option>
                {starters.data.starters.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
              {picked ? (
                <p className="mt-1 max-w-3xl text-xs text-muted-foreground">
                  {picked.about} Shows: {picked.shows.join(", ")}.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
      <Textarea
        aria-label="The workflow, as JSON"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setFound(null);
        }}
        spellCheck={false}
        className="max-h-[60vh] min-h-72 overflow-auto font-mono text-xs"
      />
      <p className="text-xs text-muted-foreground">
        Nodes are typed (<code>radar flow types</code> lists them); a node starts <code>after</code> another's outcome, and{" "}
        <code>ends</code> names the outcomes that finish a run. <code>radar flow guide</code> has the whole language.
      </p>
      {found ? (
        found.error && !found.problems.length ? (
          <p className="text-sm text-destructive">{found.error}</p>
        ) : (
          <Problems problems={found.problems} />
        )
      ) : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <Input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why (kept in its history)" />
        <Input value={hypothesis} onChange={(e) => setHypothesis(e.target.value)} placeholder="What you expect to change (optional)" />
        <Input
          value={removes}
          onChange={(e) => setRemoves(e.target.value)}
          placeholder="Nodes it drops on purpose (optional): a, b"
          className="font-mono"
        />
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Save as a draft (not live until you make it
          live)
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          onClick={() =>
            check.mutate(undefined, {
              onSuccess: (r) => setFound({ problems: r.problems ?? [], ...(r.error ? { error: r.error } : {}) }),
            })
          }
          disabled={check.isPending}
        >
          Check
        </Button>
        <Button
          onClick={() =>
            save.mutate(undefined, {
              onSuccess: (r) => (r.ok ? onDone() : setFound({ problems: r.problems ?? [], ...(r.error ? { error: r.error } : {}) })),
            })
          }
          disabled={!name || !why.trim() || save.isPending}
        >
          Save
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
      {save.error ? <p className="text-sm text-destructive">{save.error.message}</p> : null}
    </div>
  );
}

/** Starting a run: its title, brief, repo and the workflow's inputs. */
function Starter({ flow, onDone }: { flow: WfFlow; onDone: () => void }) {
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const [repo, setRepo] = useState("");
  const [input, setInput] = useState<Record<string, string>>({});
  const start = useAction(
    () => api<{ id: string }>(`/api/flows/${flow.name}/start`, { method: "POST", body: { title, brief, repo, input } }),
    (r) => `Started ${r.id}`,
  );
  return (
    <div className="mb-3 grid gap-2 rounded-lg border border-dashed p-3 sm:grid-cols-2">
      <Input aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What it's for (its title)" />
      <Input aria-label="Repo" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="Repo (optional)" className="font-mono" />
      <Textarea
        aria-label="Brief"
        value={brief}
        onChange={(e) => setBrief(e.target.value)}
        placeholder="Brief (optional)"
        className="sm:col-span-2"
      />
      {Object.entries(flow.doc.inputs ?? {}).map(([k, i]) => (
        <Input
          key={k}
          aria-label={k}
          type={i.sensitive ? "password" : "text"}
          value={input[k] ?? ""}
          onChange={(e) => setInput({ ...input, [k]: e.target.value })}
          placeholder={`${k}${i.default !== undefined ? ` (default ${JSON.stringify(i.default)})` : " (needed)"}${i.about ? `: ${i.about}` : ""}`}
        />
      ))}
      <div className="flex items-center gap-2 sm:col-span-2">
        <Button onClick={() => start.mutate(undefined, { onSuccess: () => onDone() })} disabled={!title.trim() || start.isPending}>
          <PlayIcon /> Start
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <span className="text-xs text-muted-foreground">Its tickets are queued as you.</span>
      </div>
      {start.error ? <p className="text-sm text-destructive sm:col-span-2">{start.error.message}</p> : null}
    </div>
  );
}

/** Its versions, newest first, with why and what was expected; one made live, the live one rolled back. */
function History({ flow }: { flow: WfFlow }) {
  const h = useApi<{ versions: WfVersion[]; live: number | null }>(`/api/flows/${flow.name}/history`);
  const act = useAction(
    (o: { what: "promote" | "rollback" | "restore"; version?: number; why: string }) =>
      api<WfSaved>(`/api/flows/${flow.name}/${o.what}`, { method: "POST", body: { version: o.version, why: o.why } }),
    (_, o) =>
      o.what === "rollback"
        ? `Rolled ${flow.name} back`
        : o.what === "promote"
          ? `v${o.version} is live`
          : `Restored v${o.version} as a new version`,
  );
  const ask = (what: "promote" | "rollback" | "restore", version?: number) => {
    const why = window.prompt(
      what === "rollback" ? `Why roll ${flow.name} back?` : `Why ${what === "promote" ? "make" : "restore"} v${version}?`,
    );
    if (why?.trim()) act.mutate({ what, ...(version !== undefined ? { version } : {}), why });
  };
  if (!h.data) return <Skeleton className="h-24" />;
  return (
    <ul className="mb-3 divide-y rounded-lg border bg-card text-sm">
      {[...h.data.versions].reverse().map((v) => (
        <li key={v.version} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2">
          <span className="font-mono text-xs">v{v.version}</span>
          {v.version === h.data?.live ? <Badge variant="outline">live</Badge> : null}
          <span className="min-w-0 flex-1 text-heading">
            {v.why}
            {v.hypothesis ? <span className="text-muted-foreground"> · expects: {v.hypothesis}</span> : null}
          </span>
          <span className="font-mono text-xs text-muted-foreground" title={new Date(v.at).toLocaleString()}>
            {v.by} · {agoText(v.at)}
          </span>
          {v.version === h.data?.live ? (
            <Button size="sm" variant="ghost" onClick={() => ask("rollback")} disabled={act.isPending}>
              Roll back
            </Button>
          ) : (
            <>
              <Button size="sm" variant="ghost" onClick={() => ask("promote", v.version)} disabled={act.isPending}>
                Make live
              </Button>
              <Button size="sm" variant="ghost" onClick={() => ask("restore", v.version)} disabled={act.isPending}>
                Restore
              </Button>
            </>
          )}
        </li>
      ))}
      {act.error ? <li className="px-4 py-2 text-destructive">{act.error.message}</li> : null}
    </ul>
  );
}

function RunRow({ r, picked, onPick }: { r: WfRun; picked: boolean; onPick: () => void }) {
  const act = useAction(
    (o: { what: "stop" | "resume"; why: string }) => api(`/api/flow-runs/${r.id}/${o.what}`, { method: "POST", body: { why: o.why } }),
    (_, o) => (o.what === "stop" ? `Stopped ${r.id}` : `Resumed ${r.id}`),
  );
  const ask = (what: "stop" | "resume") => {
    const why = window.prompt(what === "stop" ? `Why stop ${r.id}?` : `What was fixed, so ${r.id} can go on?`);
    if (why?.trim()) act.mutate({ what, why });
  };
  const tickets = r.nodes.filter((n) => n.status === "running" && n.ticket);
  return (
    <li className={cn("flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2", picked && "bg-accent/50")}>
      <button
        type="button"
        onClick={onPick}
        className="font-mono text-xs text-muted-foreground hover:text-foreground"
        title="Show it on the graph"
      >
        {r.id}
      </button>
      <span className="order-first w-full min-w-0 truncate text-heading sm:order-none sm:w-auto sm:flex-1">
        {r.title}
        {r.trigger ? <span className="ml-2 font-mono text-xs text-muted-foreground">by {r.trigger}</span> : null}
        <span className="ml-2 font-mono text-xs text-muted-foreground">v{r.version}</span>
      </span>
      <span className={cn("text-xs", r.status === "stuck" ? "text-destructive" : "text-muted-foreground")}>
        {runWhere(r)}
        {tickets.map((n) => (
          <span key={`${n.node}-${n.attempt}`}>
            {" · "}
            <a href={`#/ticket/${encodeURIComponent(n.ticket as string)}`}>{n.ticket}</a>
          </span>
        ))}
        {r.nodes.some((n) => n.status === "running" && n.ask) ? <> · waiting on your answer in the Inbox</> : null}
      </span>
      <span className="font-mono text-xs text-muted-foreground" title={new Date(r.started_at).toLocaleString()}>
        {agoText(r.started_at)}
      </span>
      {r.status === "running" ? (
        <Button size="sm" variant="ghost" onClick={() => ask("stop")} disabled={act.isPending}>
          Stop
        </Button>
      ) : r.status === "stuck" ? (
        <Button size="sm" variant="outline" onClick={() => ask("resume")} disabled={act.isPending}>
          Resume
        </Button>
      ) : null}
    </li>
  );
}

export default function FlowsSection({ narrow }: { narrow: boolean }) {
  const v = useApi<WfView>("/api/flows");
  const [pick, setPick] = useState<string | null>(null);
  const [runPick, setRunPick] = useState<string | null>(null);
  const [mode, setMode] = useState<"none" | "start" | "edit" | "json" | "new" | "history">("none");
  // The workflow picked, else the one with the latest run, else the first.
  const f = v.data
    ? (v.data.flows.find((x) => x.name === pick) ?? v.data.flows.find((x) => x.name === v.data?.runs[0]?.workflow) ?? v.data.flows[0])
    : undefined;
  const lock = useAction(
    () => api(`/api/flows/${f?.name}/lock`, { method: "POST", body: { locked: !f?.locked } }),
    () => (f?.locked ? `Unlocked ${f?.name}` : `Locked ${f?.name}: only you change it`),
  );
  if (v.error || !v.data) return null;
  const { flows, runs } = v.data;
  const mine = runs.filter((r) => r.workflow === f?.name);
  const shown = mine.find((r) => r.id === runPick) ?? null;
  const n = f?.numbers;
  return (
    <section aria-label="Workflows">
      <div className="mt-8 mb-1 flex items-baseline gap-2">
        <h2 className="text-lg">Workflows</h2>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setMode(mode === "new" ? "none" : "new")}>
          <PlusIcon /> New workflow
        </Button>
      </div>
      <p className="mb-3 max-w-3xl text-sm text-muted-foreground">
        Work as a graph of steps. Each node files a ticket, runs commands, asks you, chooses, waits, repeats or runs another workflow, and
        ends by one outcome; the nodes after that outcome go next. Every version is kept, and every save is checked first.
      </p>
      {mode === "new" ? <Editor flow={null} onDone={() => setMode("none")} /> : null}
      {!f ? (
        mode === "new" ? null : (
          <Empty icon={<WaypointsIcon />} title="No workflows yet">
            Write one with New workflow, or save one with radar flow set &lt;name&gt; --file &lt;path&gt;; radar flow guide explains the
            language.
          </Empty>
        )
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-1">
            {flows.map((x) => (
              <button
                type="button"
                key={x.name}
                onClick={() => {
                  setPick(x.name);
                  setRunPick(null);
                  if (mode !== "new") setMode("none");
                }}
                className={cn(
                  "rounded-lg px-2.5 py-1 font-mono text-sm transition-colors",
                  x.name === f.name ? "bg-accent text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {x.name}
                {x.locked ? <LockIcon className="ml-1 inline size-3" /> : null}
                {x.problems.some((p) => p.level === "error") ? <span className="ml-1 text-destructive">•</span> : null}
              </button>
            ))}
          </div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="font-heading text-heading">{f.title}</span>
            <Badge variant="outline">
              v{f.version}
              {f.live === f.version ? " live" : f.live === null ? " (none live)" : ""}
            </Badge>
            {f.latest > f.version ? <Badge variant="outline">draft v{f.latest}</Badge> : null}
            <span className="text-sm text-muted-foreground">ends: {Object.keys(f.doc.ends).join(", ")}</span>
            <span className="ml-auto flex gap-1">
              <Button size="sm" onClick={() => setMode(mode === "start" ? "none" : "start")}>
                <PlayIcon /> Start a run
              </Button>
              {narrow ? null : (
                <Button size="sm" variant="outline" onClick={() => setMode(mode === "edit" ? "none" : "edit")}>
                  <PencilIcon /> Edit
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setMode(mode === "json" ? "none" : "json")} title="Edit it as JSON">
                <BracesIcon /> JSON
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setMode(mode === "history" ? "none" : "history")}>
                <HistoryIcon /> Versions
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => lock.mutate()}
                disabled={lock.isPending}
                title="A locked workflow only you change"
              >
                {f.locked ? <LockIcon /> : <LockOpenIcon />} {f.locked ? "Unlock" : "Lock"}
              </Button>
            </span>
          </div>
          {f.about ? <p className="mb-2 text-sm text-muted-foreground">{f.about}</p> : null}
          {n ? (
            <p className="mb-2 text-sm text-muted-foreground">
              {f.doc.goal ? <span className="text-heading">{f.doc.goal.about} </span> : null}
              {n.runs ? (
                <>
                  {n.runs} run{n.runs === 1 ? "" : "s"} in 30 days
                  {n.metric ? (
                    <span className={cn(n.metric.ok === false && "text-destructive", n.metric.ok && "text-primary")}>
                      {" "}
                      · {metricText(n.metric)}
                    </span>
                  ) : null}
                  {n.guardrails.map((g) => (
                    <span key={g.name} className={cn(g.ok === false && "text-destructive")}>
                      {" "}
                      · {metricText(g)}
                    </span>
                  ))}
                  {n.stuck ? <span className="text-destructive"> · {n.stuck} stuck</span> : null}
                  {n.minutes !== null ? ` · median ${Math.round(n.minutes)}m` : ""}
                  {n.cost ? ` · $${n.cost.toFixed(2)}` : ""}
                </>
              ) : (
                "No runs in 30 days."
              )}
            </p>
          ) : null}
          {mode === "start" ? <Starter flow={f} onDone={() => setMode("none")} /> : null}
          {mode === "json" ? <Editor key={`${f.name}@${f.latest}`} flow={f} onDone={() => setMode("none")} /> : null}
          {mode === "edit" && !narrow ? (
            <Suspense fallback={<Skeleton className="h-96" />}>
              <GraphEditor key={`${f.name}@${f.latest}`} flow={f} onDone={() => setMode("none")} />
            </Suspense>
          ) : null}
          {mode === "history" ? <History key={`${f.name}@${f.latest}`} flow={f} /> : null}
          {f.triggers.length ? (
            <ul className="mb-2 space-y-0.5 text-sm text-muted-foreground">
              {f.triggers.map((t) => (
                <li key={t.node}>
                  <span className="font-mono text-xs">{t.node}</span> ({t.type.replace(/^core\//, "").replace(/@\d+$/, "")}) started{" "}
                  {t.today} of at most {t.max} runs today
                </li>
              ))}
            </ul>
          ) : null}
          <Problems problems={f.problems} />
          {mode === "edit" && !narrow ? null : narrow ? (
            <pre className="overflow-x-auto rounded-lg border bg-card p-3 font-mono text-xs">{f.text}</pre>
          ) : (
            <Suspense fallback={<Skeleton className="h-80" />}>
              <NodesGraph
                doc={f.doc}
                shape={`${f.name}@${f.version}`}
                numbers={f.numbers.nodes}
                edgeNumbers={f.numbers.edges}
                problems={f.problems}
                run={shown && shown.version === f.version ? shown.nodes : null}
                end={shown?.end ?? null}
                height={Math.max(280, Math.min(620, 140 + Object.keys(f.doc.nodes).length * 70))}
              />
            </Suspense>
          )}
          {shown && shown.version !== f.version ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {shown.id} runs v{shown.version}; the graph shows v{f.version}.
            </p>
          ) : null}
          <h3 className="mt-4 mb-2 text-sm font-medium text-heading">Runs</h3>
          {mine.length ? (
            <ul className="divide-y rounded-lg border bg-card text-sm">
              {mine.map((r) => (
                <RunRow key={r.id} r={r} picked={r.id === runPick} onPick={() => setRunPick(r.id === runPick ? null : r.id)} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No runs yet.</p>
          )}
        </>
      )}
    </section>
  );
}
