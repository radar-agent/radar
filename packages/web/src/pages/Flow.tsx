// How work flows (#/flow?stream=…): each stage, the role it runs for that stream's work and why, where its work goes
// next, and what it did lately; the workflows that bind stages to roles, with each stage's rules in order. A stage's
// rules can be edited here (RuleEditor), as `radar workflow set` does; locking a workflow is yours, here. Below them,
// the flows (the flows module, when it's loaded; FlowsSection).
import { LockIcon, LockOpenIcon, PencilIcon, WaypointsIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { RuleEditor } from "@/components/RuleEditor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, PageHeader, Skeleton } from "@/components/ui/misc";
import { api, type Flow, type FlowRule, type FlowWorkflow, qs, type StreamSummary, useAction, useApi } from "@/lib/api";
import { cn } from "@/lib/utils";

const FlowGraph = lazy(() => import("@/components/FlowGraph"));
const FlowsSection = lazy(() => import("@/components/FlowsSection"));

/** Whether the screen is too narrow to read the graph (below Tailwind's md). */
function useNarrow() {
  const q = "(max-width: 767px)";
  const [narrow, setNarrow] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}

const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));

/** A rule in words, as `radar workflow show` writes it. */
const ruleText = (r: FlowRule) => {
  const w = r.when;
  if (!w) return r.role;
  const parts = [
    w.state?.length ? `in state ${w.state.join(" or ")}` : "",
    w.checks ? `a failing check ~ /${w.checks}/` : "",
    w.labels?.length ? `labelled ${w.labels.join(" or ")}` : "",
    w.title ? `title ~ /${w.title}/` : "",
  ];
  return `${r.role} when ${parts.filter(Boolean).join(" and ")}`;
};

function WorkflowCard({ w }: { w: FlowWorkflow }) {
  const lock = useAction(
    () => api(`/api/workflows/${w.name}/lock`, { method: "POST", body: { locked: !w.locked } }),
    w.locked ? `${w.name} unlocked: Radar may change it` : `${w.name} locked: only you change it`,
  );
  const scope = [w.streams.length ? `streams ${w.streams.join(", ")}` : "", w.repos.length ? `repos ${w.repos.join(", ")}` : ""]
    .filter(Boolean)
    .join(" in ");
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm text-heading">{w.name}</span>
        <Badge variant="outline">v{w.version}</Badge>
        <span className="text-sm text-muted-foreground">{scope || "all work"}</span>
        {w.off ? <Badge variant="secondary">off</Badge> : null}
        <Button size="sm" variant="ghost" className="ml-auto" disabled={lock.isPending} onClick={() => lock.mutate()}>
          {w.locked ? <LockIcon /> : <LockOpenIcon />}
          {w.locked ? "Locked" : "Lock"}
        </Button>
      </div>
      {w.about ? <p className="mt-1 text-sm text-muted-foreground">{w.about}</p> : null}
      <dl className="mt-3 grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-1 text-sm">
        {Object.entries(w.stages).map(([stage, rules]) => (
          <div key={stage} className="contents">
            <dt className="font-mono text-muted-foreground">{stage}</dt>
            <dd className="min-w-0 break-words">{rules.map(ruleText).join(", else ")}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 font-mono text-xs text-muted-foreground">
        changed by {w.updated_by} · radar workflow history {w.name}
      </div>
    </div>
  );
}

/** The flow as a list, for a screen too narrow to read the graph: each stage, its role and numbers, where it goes. */
function StageList({ flow, onPick, picked }: { flow: Flow; picked: string | null; onPick: (id: string | null) => void }) {
  return (
    <div className="divide-y rounded-lg border bg-card">
      {flow.stages.map((s) => {
        const runs = s.numbers.reduce((n, x) => n + x.runs, 0);
        return (
          <button
            type="button"
            key={s.id}
            onClick={() => onPick(picked === s.id ? null : s.id)}
            className={cn("block w-full px-4 py-3 text-left", picked === s.id && "bg-accent")}
          >
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-medium text-heading">{s.title}</span>
              <span className="ml-auto font-mono text-xs text-muted-foreground">
                {runs ? `${runs} run${runs === 1 ? "" : "s"}` : "no runs"}
              </span>
            </div>
            <div className="mt-0.5 truncate font-mono text-xs">
              <span className={s.role !== s.defaultRole ? "text-primary" : ""}>{s.role}</span>
              <span className="text-muted-foreground"> · {s.workflow ?? "default"}</span>
            </div>
            <div className="mt-0.5 truncate text-xs text-muted-foreground">→ {s.next.map((n) => flow.ends[n.to] ?? n.to).join(", ")}</div>
          </button>
        );
      })}
    </div>
  );
}

export function FlowPage({ stream }: { stream: string }) {
  const f = useApi<Flow>(`/api/workflows/flow${qs({ stream })}`);
  const streams = useApi<StreamSummary[]>("/api/streams");
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const narrow = useNarrow();
  const tabs = [
    { stream: "", label: "Any work" },
    ...(streams.data ?? []).map((s) => ({ stream: s.name, label: s.name === "general" ? "General" : s.name })),
  ];
  const stage = f.data?.stages.find((s) => s.id === picked) ?? null;
  return (
    <>
      <PageHeader
        title="Flow"
        sub="How work moves through Radar: each stage, the role that runs it and why, and where its work goes next. Workflows choose a stage's role for a stream or a repo; with none, a stage runs its own role. Click a stage for its arrows and numbers."
      />
      <div className="mb-4 flex flex-wrap gap-1">
        {tabs.map((t) => (
          <a
            key={t.stream}
            href={`#/flow${qs({ stream: t.stream })}`}
            className={cn(
              "rounded-lg px-2.5 py-1 text-sm no-underline transition-colors",
              t.stream === stream ? "bg-accent font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {t.label}
          </a>
        ))}
      </div>
      {f.error ? (
        <Empty icon={<WaypointsIcon />} title="Couldn't load the flow">
          {f.error.message}
        </Empty>
      ) : f.isLoading || !f.data ? (
        <Skeleton className="h-[60vh]" />
      ) : (
        <>
          {narrow ? (
            <StageList flow={f.data} picked={picked} onPick={setPicked} />
          ) : (
            <Suspense fallback={<Skeleton className="h-[60vh]" />}>
              <FlowGraph flow={f.data} picked={picked} onPick={setPicked} height={Math.max(420, Math.min(720, window.innerHeight - 320))} />
            </Suspense>
          )}
          {stage ? (
            <div className="mt-4 rounded-lg border bg-card p-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-heading text-heading">{stage.title}</span>
                <span className="font-mono text-xs text-muted-foreground">{stage.id}</span>
                {editing === stage.id ? null : (
                  <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setEditing(stage.id)}>
                    <PencilIcon />
                    Edit rules
                  </Button>
                )}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">{stage.about}</p>
              <p className="mt-2 text-sm">
                Runs as <span className="font-mono">{stage.role}</span>: {stage.why}
                {stage.role !== stage.defaultRole ? ` (its own role is ${stage.defaultRole})` : ""}.
              </p>
              {editing === stage.id ? (
                <RuleEditor key={`${stage.id}-${stream}`} flow={f.data} stage={stage} stream={stream} onDone={() => setEditing(null)} />
              ) : null}
              <ul className="mt-2 space-y-0.5 text-sm text-muted-foreground">
                {stage.next.map((n) => (
                  <li key={`${n.to}-${n.when}`}>
                    → <span className="text-foreground">{f.data.ends[n.to] ?? n.to}</span> when {n.when}
                  </li>
                ))}
              </ul>
              {stage.numbers.length ? (
                <table className="mt-3 w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="font-normal">role</th>
                      <th className="font-normal">workflow</th>
                      <th className="text-right font-normal">runs</th>
                      <th className="text-right font-normal">handed back</th>
                      <th className="text-right font-normal">tokens a run</th>
                      <th className="text-right font-normal">after it, a ticket took</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono">
                    {stage.numbers.map((n) => (
                      <tr key={`${n.role}-${n.workflow}`}>
                        <td>{n.role}</td>
                        <td className="text-muted-foreground">{n.workflow ?? "none"}</td>
                        <td className="text-right">{n.runs}</td>
                        <td className="text-right">{n.back + n.failed ? `${n.back}/${n.back + n.failed}` : "–"}</td>
                        <td className="text-right">{k(n.fresh)}</td>
                        <td className="text-right">{n.after ? `${k(n.after.fresh)} tok, ${n.after.rounds.toFixed(1)} rounds` : "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="mt-3 text-sm text-muted-foreground">No runs in the last {f.data.days} days.</p>
              )}
            </div>
          ) : null}
          <h2 className="mt-8 mb-3 text-lg">Workflows</h2>
          {f.data.workflows.length ? (
            <div className="grid gap-3 lg:grid-cols-2">
              {f.data.workflows.map((w) => (
                <WorkflowCard key={w.name} w={w} />
              ))}
            </div>
          ) : (
            <Empty icon={<WaypointsIcon />} title="No workflows yet">
              Every stage runs its own role. Radar makes one with radar workflow set when a stream's work needs another role at a stage; you
              can make one here by clicking a stage and editing its rules.
            </Empty>
          )}
          <Suspense fallback={null}>
            <FlowsSection narrow={narrow} />
          </Suspense>
        </>
      )}
    </>
  );
}
