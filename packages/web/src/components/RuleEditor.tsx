// Editing one stage's rules in a workflow, on the Flow page: the role for each rule (a script marked as one, with what
// that role cost on this stage lately), its conditions, their order, and why; saved as a new version of the workflow
// (PATCH /api/workflows/<name>), which refuses what doesn't fit and says why.
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type Flow, type FlowRule, type FlowStage, type RoleInfo, useAction, useApi } from "@/lib/api";

const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));

/** A rule as the form holds it: conditions as text, empty for none. */
type Draft = { role: string; state: string; checks: string; labels: string; title: string };
const toDraft = (r: FlowRule): Draft => ({
  role: r.role,
  state: r.when?.state?.join(", ") ?? "",
  checks: r.when?.checks ?? "",
  labels: r.when?.labels?.join(", ") ?? "",
  title: r.when?.title ?? "",
});
const list = (v: string) =>
  v
    .split(",")
    .map((l) => l.trim())
    .filter(Boolean);
function toRule(d: Draft): FlowRule {
  const labels = list(d.labels);
  const state = list(d.state);
  const when = {
    ...(state.length ? { state } : {}),
    ...(d.checks.trim() ? { checks: d.checks.trim() } : {}),
    ...(labels.length ? { labels } : {}),
    ...(d.title.trim() ? { title: d.title.trim() } : {}),
  };
  return { role: d.role, ...(Object.keys(when).length ? { when } : {}) };
}

/** The workflow a stage's rules are edited in: the one that chose its role, else a new one for the tab's stream (or
 *  for all work, on Any work). */
export function editTarget(flow: Flow, stage: FlowStage, stream: string) {
  const name = stage.workflow?.split("@")[0] ?? (stream || "all-work");
  const existing = flow.workflows.find((w) => w.name === name) ?? null;
  return { name, existing, streams: existing ? existing.streams : stream ? [stream] : [] };
}

export function RuleEditor({ flow, stage, stream, onDone }: { flow: Flow; stage: FlowStage; stream: string; onDone: () => void }) {
  const uid = useId();
  const roles = useApi<{ roles: RoleInfo[] }>("/api/roles");
  const { name, existing, streams } = editTarget(flow, stage, stream);
  const [rules, setRules] = useState<Draft[]>(() => (existing?.stages[stage.id] ?? [{ role: stage.role }]).map(toDraft));
  const [why, setWhy] = useState("");
  const save = useAction(
    () =>
      api(`/api/workflows/${name}`, {
        method: "PATCH",
        body: { stages: { [stage.id]: rules.map(toRule) }, ...(existing ? {} : { streams }), why },
      }),
    `${name}: ${stage.title} saved as a new version`,
  );
  const cost = (role: string) => {
    const n = stage.numbers.filter((x) => x.role === role);
    const runs = n.reduce((a, x) => a + x.runs, 0);
    return runs
      ? `${k(n.reduce((a, x) => a + x.fresh * x.runs, 0) / runs)} tok a run over ${runs} run${runs === 1 ? "" : "s"}`
      : "no runs here yet";
  };
  const set = (i: number, p: Partial<Draft>) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const move = (i: number, by: number) =>
    setRules((rs) => {
      const next = [...rs];
      const [r] = next.splice(i, 1);
      next.splice(i + by, 0, r as Draft);
      return next;
    });
  const options = (roles.data?.roles ?? []).filter((r) => r.kind === "worker" || r.name === stage.defaultRole);
  return (
    <div className="mt-4 rounded-lg border border-dashed p-3">
      <div className="text-sm">
        Rules for <span className="font-mono">{stage.id}</span> in{" "}
        <span className="font-mono">{existing ? `${name} v${existing.version}` : `a new workflow, ${name}`}</span>
        {existing ? "" : streams.length ? ` (stream ${streams.join(", ")})` : " (all work)"}
        {existing?.locked ? ", locked: only you change it" : ""}. The first rule that matches runs; a rule with no condition goes last.
      </div>
      <ol className="mt-3 space-y-2">
        {rules.map((r, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rules have no identity but their place
          <li key={i} className="rounded-md bg-muted/40 p-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-5 text-right font-mono text-xs text-muted-foreground">{i + 1}</span>
              <select
                aria-label={`Rule ${i + 1}'s role`}
                className="h-8 rounded-md border bg-background px-2 font-mono text-sm"
                value={r.role}
                onChange={(e) => set(i, { role: e.target.value })}
              >
                {options.some((o) => o.name === r.role) ? null : <option value={r.role}>{r.role}</option>}
                {options.map((o) => (
                  <option key={o.name} value={o.name}>
                    {o.name}
                    {o.script ? " (script)" : ""}
                    {o.name === stage.defaultRole ? " (the stage's own)" : ""}
                  </option>
                ))}
              </select>
              <span className="text-xs text-muted-foreground">{cost(r.role)}</span>
              <span className="ml-auto flex gap-1">
                <Button size="icon" variant="ghost" aria-label="Up" disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUpIcon />
                </Button>
                <Button size="icon" variant="ghost" aria-label="Down" disabled={i === rules.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDownIcon />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="Remove"
                  disabled={rules.length === 1}
                  onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}
                >
                  <Trash2Icon />
                </Button>
              </span>
            </div>
            <div className="mt-2 grid gap-2 pl-7 sm:grid-cols-2 lg:grid-cols-4">
              <Input
                aria-label="In any of these states"
                placeholder="in state (conflict, behind)"
                list={`${uid}-states`}
                value={r.state}
                onChange={(e) => set(i, { state: e.target.value })}
              />
              <Input
                aria-label="A failing check's name matches"
                placeholder="failing check ~ (regex)"
                value={r.checks}
                onChange={(e) => set(i, { checks: e.target.value })}
              />
              <Input
                aria-label="Labelled"
                placeholder="labelled (a, b)"
                value={r.labels}
                onChange={(e) => set(i, { labels: e.target.value })}
              />
              <Input
                aria-label="Title matches"
                placeholder="title ~ (regex)"
                value={r.title}
                onChange={(e) => set(i, { title: e.target.value })}
              />
            </div>
          </li>
        ))}
      </ol>
      {stage.states?.length ? (
        <p className="mt-2 text-xs text-muted-foreground">
          States this stage's work can be in:{" "}
          {stage.states.map((st, j) => (
            <span key={st.id} title={st.about}>
              {j ? ", " : ""}
              <span className="font-mono">{st.id}</span>
            </span>
          ))}
          . A rule with several matches when any holds.
        </p>
      ) : null}
      <datalist id={`${uid}-states`}>
        {(stage.states ?? []).map((st) => (
          <option key={st.id} value={st.id} />
        ))}
      </datalist>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setRules((rs) => [...rs, { role: stage.defaultRole, state: "", checks: "", labels: "", title: "" }])}
        >
          <PlusIcon />
          Add a rule
        </Button>
        <label htmlFor={`${uid}-why`} className="sr-only">
          Why
        </label>
        <Input
          id={`${uid}-why`}
          className="min-w-48 flex-1"
          placeholder="Why (kept in its history)"
          value={why}
          onChange={(e) => setWhy(e.target.value)}
        />
        <Button size="sm" disabled={!why.trim() || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onDone })}>
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
