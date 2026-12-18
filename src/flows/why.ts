// `radar flow why <run>`: what a run did and, when it missed its goal or stopped, where to look first, in order of trust
// (docs/plans/workflow-language.md, "Finding the node to change"): a contract that failed, then an error, a timeout or
// the node it stuck at, then the node that took most of its cost, time or rework. Everything is read from the run's
// records; no model is asked. A change to try is replayed with `radar flow dry-run`.

import type { Db } from "../data/db.ts";
import * as execs from "./data/wf-execs.ts";
import type { RunRow } from "./data/wf-runs.ts";
import * as runs from "./data/wf-runs.ts";

export type Finding = { kind: "contract" | "error" | "stuck" | "cost" | "time" | "rework"; node: string; says: string };

export type Step = { node: string; scope: string; attempt: number; outcome: string | null; minutes: number | null; cost: number };

export type Why = {
  run: RunRow;
  /** Whether it reached one of its goal's ends: null when the goal isn't a share of ends, or it hasn't ended. */
  met: boolean | null;
  path: Step[];
  findings: Finding[];
  next: string[];
};

/** A node with at least this share of a run's cost or time is named. */
const HEAVY = 0.4;

export function whyRun(db: Db, id: string): Why | null {
  const run = runs.get(db, id);
  if (!run) return null;
  const rows = execs.ofRun(db, id).filter((e) => e.status === "ended" || e.status === "cancelled" || e.status === "running");
  const cost = execs.costs(db, [id]);
  const path: Step[] = rows.map((e) => ({
    node: e.node,
    scope: e.scope,
    attempt: e.attempt,
    outcome: e.status === "running" ? null : (e.outcome ?? "cancelled"),
    minutes: e.ended_at === null ? null : (e.ended_at - e.started_at) / 60_000,
    cost: cost.get(e.id) ?? 0,
  }));
  const metric = run.doc.goal?.metric;
  const met = run.status === "ended" && metric?.ends?.length ? metric.ends.includes(String(run.ended_by)) : null;
  const findings: Finding[] = [];
  for (const e of rows)
    if (e.contract?.length) findings.push({ kind: "contract", node: e.node, says: `its contract failed: ${e.contract.join("; ")}` });
  for (const e of rows) {
    if (run.status === "stuck" && e.node === run.stuck_at) continue;
    if (e.outcome === "timed-out")
      findings.push({ kind: "error", node: e.node, says: `it ran past its timeout${e.error ? ` (${e.error})` : ""}` });
    else if (e.error) findings.push({ kind: "error", node: e.node, says: e.error });
  }
  if (run.status === "stuck") findings.push({ kind: "stuck", node: run.stuck_at ?? "", says: `the run is stuck here: ${run.why ?? ""}` });
  const total = path.reduce((a, p) => a + p.cost, 0);
  const time = path.reduce((a, p) => a + (p.minutes ?? 0), 0);
  const sum = (f: (p: Step) => number) => {
    const by = new Map<string, number>();
    for (const p of path) by.set(p.node, (by.get(p.node) ?? 0) + f(p));
    return [...by].sort((a, b) => b[1] - a[1])[0];
  };
  const dear = sum((p) => p.cost);
  if (dear && total > 0 && dear[1] / total >= HEAVY)
    findings.push({
      kind: "cost",
      node: dear[0],
      says: `${Math.round((dear[1] / total) * 100)}% of the run's cost ($${dear[1].toFixed(2)})`,
    });
  const slow = sum((p) => p.minutes ?? 0);
  const timed = new Set(path.filter((p) => (p.minutes ?? 0) > 0).map((p) => p.node)).size;
  if (slow && timed > 1 && slow[1] >= 1 && slow[1] / time >= HEAVY)
    findings.push({
      kind: "time",
      node: slow[0],
      says: `${Math.round((slow[1] / time) * 100)}% of the time its nodes took (${Math.round(slow[1])}m)`,
    });
  const again = new Map<string, number>();
  for (const p of path) if (p.attempt > 1 || /#([2-9]|\d\d)/.test(p.scope)) again.set(p.node, (again.get(p.node) ?? 0) + 1);
  for (const [node, n] of [...again].sort((a, b) => b[1] - a[1]).slice(0, 2))
    findings.push({ kind: "rework", node, says: `ran ${n} more time${n === 1 ? "" : "s"} (a retry or another round of its loop)` });
  const first = findings[0];
  const next = first?.node
    ? [
        `radar flow show ${run.workflow} --version ${run.version}   ${first.node} as it was`,
        `radar flow dry-run ${run.workflow} --replay ${run.id}   the newest version on this run's inputs, before it spends anything`,
      ]
    : [];
  return { run, met, path, findings, next };
}

const mins = (m: number | null) => (m === null ? "running" : m < 90 ? `${Math.round(m)}m` : `${(m / 60).toFixed(1)}h`);

export function whyText(w: Why): string {
  const r = w.run;
  const metric = r.doc.goal?.metric;
  const state =
    r.status === "ended"
      ? `ended at ${r.ended_by}${w.met === null ? "" : w.met ? `, one of the goal's ends (${metric?.ends?.join(", ")})` : `, not one of the goal's ends (${metric?.ends?.join(", ")})`}`
      : r.status;
  const steps = w.path.map(
    (p) =>
      `  ${`${p.scope ? `${p.scope}/` : ""}${p.node}${p.attempt > 1 ? ` (try ${p.attempt})` : ""}`.padEnd(28)} ${(p.outcome ?? "…").padEnd(12)} ${mins(p.minutes)}${p.cost ? ` · $${p.cost.toFixed(2)}` : ""}`,
  );
  const found = w.findings.map((f, i) => `  ${i + 1}. ${f.node}: ${f.says}`);
  return `${[
    `${r.id}: ${r.workflow} v${r.version}, "${r.title}", ${state}.`,
    "",
    "What it did:",
    ...steps,
    "",
    found.length
      ? "Where to look, most certain first:"
      : "Nothing in its records stands out: no contract failed, nothing errored, and no node took most of its cost or time.",
    ...found,
    ...(w.next.length ? ["", "Next:", ...w.next.map((x) => `  ${x}`)] : []),
    "",
    "Read from the run's records; no model was asked.",
  ].join("\n")}\n`;
}
