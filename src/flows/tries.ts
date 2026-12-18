// Weighted tries (docs/plans/workflow-language.md, "Versions and experiments"): a candidate version takes a share of a
// workflow's new runs beside its live one, each run's version chosen by its id so it stays on one; the two are compared
// on the goal, the guardrails, time and cost over the try's own runs; a candidate that breaks a guardrail live keeps is
// stopped by Radar. Promoting a version, or anything else that moves live, ends the try (store.ts, setLive).

import { createHash } from "node:crypto";
import { type Actor, type Db, event, tx } from "../data/db.ts";
import { isPerson } from "../lib/actor.ts";
import type { Home } from "../lib/home.ts";
import { local, nowMs } from "../lib/time.ts";
import { DocError } from "../lib/workflow-doc.ts";
import { errorsOf, problemText } from "../nodes/check.ts";
import * as tries from "./data/wf-tries.ts";
import { MIN_RUNS } from "./guard.ts";
import { type MetricValue, type Numbers, numbersOf } from "./numbers.ts";
import { changedBy, checkDoc, endTry, FlowError, isLocked, listWorkflows, liveVersion, mayChange } from "./store.ts";

/** The most of new runs a candidate takes: past half, promote it. */
export const MAX_SHARE = 50;

/** Starts a try of `version` beside the live one, taking `share` percent of new runs. A try already open for the
 *  workflow ends as replaced. Who may start one is who may make the candidate live (mayChange). */
export function startTry(db: Db, home: Home, actor: Actor, name: string, version: number, share: number, why: string): tries.TryRow {
  if (!why.trim()) throw new FlowError('say why: what you expect the candidate to change (--why "…")');
  if (!Number.isInteger(share) || share < 1 || share > MAX_SHARE)
    throw new FlowError(`a try's share is a whole percent from 1 to ${MAX_SHARE} (to send every run to it, promote it)`);
  const live = liveVersion(db, name);
  if (!live) throw new FlowError(`${name} has no live version to try a candidate beside`);
  const v = liveVersion(db, name, version);
  if (!v) throw new FlowError(`${name} has no version ${version} (radar flow history ${name})`);
  if (live.version === version) throw new FlowError(`${name} v${version} is live already: try another version beside it`);
  const refused = mayChange(db, home, actor, name, live.doc, v.doc);
  if (refused) throw new FlowError(refused);
  const bad = errorsOf(checkDoc(db, home, name, v.doc));
  if (bad.length) throw new DocError(`${name} v${version} can't run as it is now:\n${problemText(bad)}`, bad);
  return tx(db, () => {
    endTry(db, name, "replaced", `v${version} is tried instead`);
    const id = tries.insert(db, {
      name,
      version,
      against: live.version,
      share,
      why: why.trim(),
      by: changedBy(actor),
      started_at: nowMs(),
    });
    event(db, actor, "flow_try_started", null, { flow: name, try: id, version, against: live.version, share, why: why.trim() });
    return tries.open(db, name) as tries.TryRow;
  });
}

/** Stops a workflow's try: its candidate takes no more new runs (runs under way keep their version). */
export function stopTry(db: Db, actor: Actor, name: string, why: string): tries.TryRow {
  if (!why.trim()) throw new FlowError('say why (--why "…")');
  if (isLocked(db, name) && !isPerson(actor)) throw new FlowError(`${name} is locked: its tries are the person's`);
  const t = endTry(db, name, "stopped", why.trim());
  if (!t) throw new FlowError(`${name} has no try under way`);
  return t;
}

/** Where a run falls in 0–99, from its id: the same id always falls in the same place. */
const bucket = (id: string): number => createHash("sha256").update(id).digest().readUInt32BE(0) % 100;

/** The version a new run of `name` with id `runId` takes when nothing names one: the candidate of an open try for its
 *  share of runs, else null (the live one). */
export function versionFor(db: Db, name: string, runId: string): number | null {
  const t = tries.open(db, name);
  return t && bucket(runId) < t.share ? t.version : null;
}

export type Side = { version: number; runs: number; finished: number; numbers: Numbers };
export type Comparison = { try: tries.TryRow; live: Side; candidate: Side; enough: boolean; broke: string[] };

/** The candidate beside the version it was tried against, each over the runs it took since the try started. */
export function compare(db: Db, t: tries.TryRow): Comparison {
  const doc = liveVersion(db, t.name, t.version)?.doc ?? null;
  const side = (version: number): Side => {
    const numbers = numbersOf(db, t.name, doc, { since: t.started_at, version });
    return { version, runs: numbers.runs, finished: numbers.runs - numbers.running, numbers };
  };
  const live = side(t.against);
  const candidate = side(t.version);
  const enough = live.finished >= MIN_RUNS && candidate.finished >= MIN_RUNS;
  const broke = enough
    ? candidate.numbers.guardrails
        .filter((g) => g.ok === false && live.numbers.guardrails.find((b) => b.name === g.name)?.ok === true)
        .map((g) => g.name)
    : [];
  return { try: t, live, candidate, enough, broke };
}

/** Stops every open try whose candidate broke a guardrail the version it's tried against kept, over the try's runs.
 *  A try the person started is left for them, and the lead hears it once. Read hourly by the conductor's flows job. */
export function guardTries(c: { db: Db; home: Home }): Comparison[] {
  const out: Comparison[] = [];
  for (const w of listWorkflows(c.db)) {
    const t = tries.open(c.db, w.name);
    if (!t || !w.live?.doc.goal?.guardrails?.length) continue;
    const cmp = compare(c.db, t);
    if (!cmp.broke.length) continue;
    const mayStop = !isPerson(t.by) && !isLocked(c.db, w.name);
    if (mayStop) endTry(c.db, w.name, "guardrail", `it broke ${cmp.broke.join(", ")}`);
    else if (tries.guardrailTold(c.db, t.id)) continue;
    event(c.db, "radar", "flow_try_guardrail", null, {
      flow: w.name,
      try: t.id,
      version: t.version,
      against: t.against,
      runs: cmp.candidate.finished,
      guardrails: cmp.broke,
      stopped: mayStop,
    });
    out.push(cmp);
  }
  return out;
}

const pctOf = (m: MetricValue | null): string => {
  if (!m || m.value === null) return "–";
  return m.share ? `${Math.round(m.value * 100)}%` : `${Math.round(m.value * 10) / 10}`;
};

/** A comparison as text: each side's runs, goal, guardrails, time and cost, and what it's waiting for. */
export function compareText(c: Comparison): string {
  const t = c.try;
  const row = (label: string, s: Side) => {
    const n = s.numbers;
    const guard = n.guardrails.map((g) => `${g.name} ${pctOf(g)}${g.ok === false ? " (missed)" : ""}`).join(", ");
    return `  ${label.padEnd(16)} ${String(s.finished).padStart(4)} done${s.runs > s.finished ? ` (+${s.runs - s.finished} running)` : ""}   goal ${pctOf(n.metric)}   ${n.minutes === null ? "–" : `${Math.round(n.minutes)} min`}   $${(s.finished ? n.cost / Math.max(1, s.finished) : 0).toFixed(2)}/run${guard ? `   ${guard}` : ""}`;
  };
  const lines = [
    `${t.name}: v${t.version} takes ${t.share}% of new runs beside v${t.against}, since ${local(t.started_at)} (${t.by}: ${t.why})${t.ended ? `; ended ${t.ended}${t.ended_why ? `: ${t.ended_why}` : ""}` : ""}`,
    row(`v${t.against} (live)`, c.live),
    row(`v${t.version} (tried)`, c.candidate),
  ];
  if (!c.enough) lines.push(`  Too few runs to judge: each side needs ${MIN_RUNS} finished.`);
  else if (c.broke.length) lines.push(`  v${t.version} broke ${c.broke.join(", ")}, which v${t.against} kept.`);
  else {
    const m = c.candidate.numbers.metric;
    const l = c.live.numbers.metric;
    if (m?.value != null && l?.value != null) {
      const better = m.want === "high" ? m.value > l.value : m.value < l.value;
      lines.push(
        `  On ${m.name}, v${t.version} is ${m.value === l.value ? "level with" : better ? "ahead of" : "behind"} v${t.against}; cost ${c.candidate.numbers.cost / Math.max(1, c.candidate.finished) > c.live.numbers.cost / Math.max(1, c.live.finished) ? "more" : "no more"} a run. radar flow promote ${t.name} ${t.version} --why "…" to make it live, or radar flow try ${t.name} --stop --why "…".`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
