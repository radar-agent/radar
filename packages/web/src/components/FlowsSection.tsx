// The Flow page's flows (the flows module; nothing at all without it): each flow drawn as its steps and the states
// between them, its triggers and the endings it has no exit for, and its runs with where each is. From here the person
// starts a run, writes or edits a flow as JSON (saved as a new version, with why), locks one, and stops or resumes a
// run: as `radar flow` does.
import { LockIcon, LockOpenIcon, PencilIcon, PlayIcon, PlusIcon, WaypointsIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Empty, Skeleton } from "@/components/ui/misc";
import { api, type FlowsFlow, type FlowsRun, type FlowsView, useAction, useApi } from "@/lib/api";
import { agoText, cn, when } from "@/lib/utils";

const StepsGraph = lazy(() => import("@/components/StepsGraph"));

/** Where a run is, in words: the step and the states that hold for it, or how it ended. */
const runWhere = (r: FlowsRun) =>
  r.status === "running"
    ? `at ${r.step ?? "its start"}${r.states.length ? `: ${r.states.filter((x) => !x.startsWith("any:")).join(", ")}` : ""}`
    : r.status === "ended"
      ? `ended at ${r.exit}`
      : `${r.status}${r.why ? `: ${r.why}` : ""}`;

const EXAMPLE = `{
  "title": "What it does",
  "about": "",
  "start": "first",
  "steps": {
    "first": {
      "ticket": { "title": "Look into {title}", "repo": null },
      "results": ["yes", "no"],
      "on": { "yes": "end:done", "no": "end:dropped", "otherwise": "end:unclear" }
    }
  }
}`;

/** Writing a flow as JSON: a new one (with its name) or a new version of one. */
function Editor({ flow, onDone }: { flow: FlowsFlow | null; onDone: () => void }) {
  const [name, setName] = useState(flow?.name ?? "");
  const [text, setText] = useState(flow ? JSON.stringify(flow.body, null, 2) : EXAMPLE);
  const [why, setWhy] = useState("");
  const save = useAction(
    () =>
      api<{ version: number; gaps: string[] }>(`/api/flows/${encodeURIComponent(name)}`, { method: "PATCH", body: { body: text, why } }),
    (r) => `Saved ${name} v${r.version}${r.gaps.length ? ` (${r.gaps.length} ending${r.gaps.length === 1 ? "" : "s"} with no exit)` : ""}`,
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
        </div>
      )}
      <Textarea
        aria-label="The flow, as JSON"
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
        className="max-h-[60vh] min-h-72 overflow-auto font-mono text-xs"
      />
      <p className="text-xs text-muted-foreground">
        Steps file a <code>ticket</code>, run a <code>flow</code>, run branches in <code>parallel</code> or <code>ask</code> the person;
        each lists its exits in <code>on</code>. The Flows page of the docs has every field; <code>radar workflow states</code> lists the
        states.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why (kept in its history)" className="min-w-0 flex-1" />
        <Button
          onClick={() =>
            save.mutate(undefined, {
              onSuccess: () => onDone(),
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

/** Starting a run: its title, brief, repo and the flow's inputs. */
function Starter({ flow, onDone }: { flow: FlowsFlow; onDone: () => void }) {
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
      {flow.inputs.map((i) => (
        <Input
          key={i.name}
          aria-label={i.name}
          value={input[i.name] ?? ""}
          onChange={(e) => setInput({ ...input, [i.name]: e.target.value })}
          placeholder={`${i.name}${i.default !== null ? ` (default ${i.default})` : " (needed)"}${i.about ? `: ${i.about}` : ""}`}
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

function RunRow({ r }: { r: FlowsRun }) {
  const act = useAction(
    (o: { what: "stop" | "resume"; why: string }) => api(`/api/flow-runs/${r.id}/${o.what}`, { method: "POST", body: { why: o.why } }),
    (_, o) => (o.what === "stop" ? `Stopped ${r.id}` : `Resumed ${r.id}`),
  );
  const ask = (what: "stop" | "resume") => {
    const why = window.prompt(what === "stop" ? `Why stop ${r.id}?` : `What was fixed, so ${r.id} can go on?`);
    if (why?.trim()) act.mutate({ what, why });
  };
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2">
      <span className="font-mono text-xs text-muted-foreground">{r.id}</span>
      <span className="order-first w-full min-w-0 truncate text-heading sm:order-none sm:w-auto sm:flex-1">
        {r.title}
        {r.trigger ? <span className="ml-2 font-mono text-xs text-muted-foreground">by {r.trigger}</span> : null}
      </span>
      <span className={cn("text-xs", r.status === "stuck" ? "text-destructive" : "text-muted-foreground")}>
        {runWhere(r)}
        {r.ticket ? (
          <>
            {" · "}
            <a href={`#/ticket/${encodeURIComponent(r.ticket)}`}>{r.ticket}</a>
          </>
        ) : null}
        {r.branches.map((b) =>
          b.ticket ? (
            <span key={b.name}>
              {" · "}
              {b.name} <a href={`#/ticket/${encodeURIComponent(b.ticket)}`}>{b.ticket}</a>
            </span>
          ) : null,
        )}
        {r.ask ? <> · waiting on your answer in the Inbox</> : null}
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
  const v = useApi<FlowsView>("/api/flows");
  const [pick, setPick] = useState<string | null>(null);
  const [mode, setMode] = useState<"none" | "start" | "edit" | "new">("none");
  const f0 = v.data
    ? (v.data.flows.find((x) => x.name === pick) ?? v.data.flows.find((x) => x.name === v.data?.runs[0]?.flow) ?? v.data.flows[0])
    : undefined;
  const lock = useAction(
    () => api(`/api/flows/${f0?.name}/lock`, { method: "POST", body: { locked: !f0?.locked } }),
    () => (f0?.locked ? `Unlocked ${f0?.name}` : `Locked ${f0?.name}: only you change it`),
  );
  if (v.error || !v.data) return null;
  const { flows, runs } = v.data;
  // The flow picked, else the one with the latest run, else the first.
  const f = f0;
  const mine = runs.filter((r) => r.flow === f?.name);
  const here: Record<string, number> = {};
  for (const r of mine) if (r.status === "running" && r.step) here[r.step] = (here[r.step] ?? 0) + 1;
  return (
    <section aria-label="Flows">
      <div className="mt-8 mb-1 flex items-baseline gap-2">
        <h2 className="text-lg">Flows</h2>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setMode(mode === "new" ? "none" : "new")}>
          <PlusIcon /> New flow
        </Button>
      </div>
      <p className="mb-3 max-w-3xl text-sm text-muted-foreground">
        Work in steps. Each step files a ticket, runs another flow, runs several at once, or asks you, and leaves by the state it ends in:
        the ticket's, its pull request's, a result its worker reports, the end the other flow reached, or your answer.
      </p>
      {mode === "new" ? <Editor flow={null} onDone={() => setMode("none")} /> : null}
      {!f ? (
        mode === "new" ? null : (
          <Empty icon={<WaypointsIcon />} title="No flows yet">
            Write one with New flow, or save one with radar flow set &lt;name&gt; --file &lt;path&gt;; radar workflow states lists the
            states a step can leave by.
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
                  if (mode !== "new") setMode("none");
                }}
                className={cn(
                  "rounded-lg px-2.5 py-1 font-mono text-sm transition-colors",
                  x.name === f.name ? "bg-accent text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {x.name}
                {x.locked ? <LockIcon className="ml-1 inline size-3" /> : null}
              </button>
            ))}
          </div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="font-heading text-heading">{f.title}</span>
            <Badge variant="outline">v{f.version}</Badge>
            <span className="text-sm text-muted-foreground">ends: {f.ends.join(", ")}</span>
            <span className="ml-auto flex gap-1">
              <Button size="sm" onClick={() => setMode(mode === "start" ? "none" : "start")}>
                <PlayIcon /> Start a run
              </Button>
              <Button size="sm" variant="outline" onClick={() => setMode(mode === "edit" ? "none" : "edit")}>
                <PencilIcon /> Edit
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => lock.mutate()}
                disabled={lock.isPending}
                title="A locked flow only you change"
              >
                {f.locked ? <LockIcon /> : <LockOpenIcon />} {f.locked ? "Unlock" : "Lock"}
              </Button>
            </span>
          </div>
          {f.about ? <p className="mb-2 text-sm text-muted-foreground">{f.about}</p> : null}
          {mode === "start" ? <Starter flow={f} onDone={() => setMode("none")} /> : null}
          {mode === "edit" ? <Editor key={`${f.name}@${f.version}`} flow={f} onDone={() => setMode("none")} /> : null}
          {f.triggers.length ? (
            <ul className="mb-2 space-y-0.5 text-sm text-muted-foreground">
              {f.triggers.map((t) => (
                <li key={t.key}>
                  <span className="font-mono text-xs">{t.key}</span> starts a run{" "}
                  {t.kind === "schedule" ? `on schedule ${t.what}` : `on ${t.what}`}
                  {t.next ? `, next ${when(t.next)}` : ""} · {t.today} today
                </li>
              ))}
            </ul>
          ) : null}
          {f.gaps.length ? (
            <p className="mb-2 text-sm text-amber-600 dark:text-amber-400">
              Endings with no exit (a run that ends one stops as stuck): {f.gaps.join("; ")}
            </p>
          ) : null}
          {narrow ? (
            <ul className="divide-y rounded-lg border bg-card text-sm">
              {f.steps.map((s) => (
                <li key={s.id} className="px-4 py-2">
                  <div className="font-mono text-xs text-muted-foreground">{s.id}</div>
                  <div className="text-heading">{s.does}</div>
                  <div className="font-mono text-xs text-muted-foreground">{s.on.map((o) => `${o.state} → ${o.to}`).join(", ")}</div>
                </li>
              ))}
            </ul>
          ) : (
            <Suspense fallback={<Skeleton className="h-80" />}>
              <StepsGraph flow={f} here={here} height={Math.max(260, Math.min(560, 120 + f.steps.length * 80))} />
            </Suspense>
          )}
          <h3 className="mt-4 mb-2 text-sm font-medium text-heading">Runs</h3>
          {mine.length ? (
            <ul className="divide-y rounded-lg border bg-card text-sm">
              {mine.map((r) => (
                <RunRow key={r.id} r={r} />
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
