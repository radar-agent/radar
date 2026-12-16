// Running flows (flows.ts): starting a run, and moving each run on, every conductor pass, by the state its current step
// is in. A step files its ticket as whoever started the run, so the queue's rules apply as if they had filed it
// (autonomy, holds, the gate, PR follow-through). A step leaves by the first exit, in the order written, whose state
// holds, or by `otherwise` once its work is over; one whose work is over with no exit for how it ended stops the run as
// stuck, and the lead hears it. A stuck top run can be resumed once what's wrong is fixed.
//
// Limits: every step entered anywhere under a top run counts toward the top run's maxSteps, so nesting can't get round
// it; a step's maxVisits sends the visit past it to its `limit` exit; flows run at most MAX_DEPTH deep; an ask waits
// ASK_TIMEOUT unless it says. A top run fixes the version of every flow it may run when it starts (`pins`).
//
// A parallel step starts every branch at once and leaves as soon as an exit over its branches holds (`all:done`,
// `any:cancelled`, `docs:documented`); what's still going under it then is stopped: a branch's flow, a branch's ticket
// that hasn't been handed back (cancelled). An ask step files an ask and leaves by the option chosen. Values pass
// between steps as templates (template.ts): a step's output (a JSON block its worker ends its handoff with), its
// result, its ticket, an answer; a template whose value is missing stops the run as stuck.
import { randomBytes } from "node:crypto";
import { type TSchema, Type } from "typebox";
import { type Actor, type Db, event, tx } from "../data/db.ts";
import * as ticketsTable from "../data/tables/tickets.ts";
import { readReply } from "../harness/reply.ts";
import { createAsk, getAsk, withdrawAsk } from "../inbox/asks.ts";
import { local, nowMs } from "../lib/time.ts";
import { statesOf, TICKET_WORK } from "../prs/work-types.ts";
import { handBackClaimed, type WorkerCtx } from "../tasks/finish.ts";
import { canQueue, createTicket, setStatus } from "../tasks/tickets.ts";
import type { RunRow } from "./data/flow-runs.ts";
import * as runs from "./data/flow-runs.ts";
import type { StepRow } from "./data/flow-steps.ts";
import * as steps from "./data/flow-steps.ts";
import type { OutputKind } from "./data/flow-versions.ts";
import {
  ASK_TIMEOUT,
  type Branch,
  durationMs,
  END,
  type FlowBody,
  FlowError,
  flowsRun,
  getFlow,
  inputProblems,
  LIMIT,
  MAX_DEPTH,
  MAX_STEPS,
  mayChange,
  NO_OUTPUT,
  OTHERWISE,
  OVER,
  type Step,
  TIMED_OUT,
} from "./flows.ts";
import { render, type TemplateContext } from "./template.ts";

export type RunInput = {
  title: string;
  brief?: string;
  repo?: string | null;
  stream?: string | null;
  input?: Record<string, string>;
  /** `<flow>#<n>`: the trigger starting it. */
  trigger?: string | null;
};

/** The ticket states after which the work is over: a step whose ticket is in one and has no exit for it is stuck. */
const ENDED = TICKET_WORK.states.filter((s) => s.ends).map((s) => s.id);
const WAITING = ["todo", "in_progress", "backlog"];
/** The retry marker a step row left by: `retry:<state>`. */
const RETRY = "retry:";

/** A result a worker reported: the last `Result: <state>` line of its handoff that names one of the step's results. */
export function resultOf(handoff: string, results: string[]): string | null {
  let got: string | null = null;
  for (const m of handoff.matchAll(/^\s*\**result(?::\**|\**:)\s*`?([a-z0-9][a-z0-9-]*)`?\s*\.?\s*$/gim)) {
    const r = (m[1] as string).toLowerCase();
    if (results.includes(r)) got = r;
  }
  return got;
}

const KIND: Record<OutputKind, () => TSchema> = {
  string: () => Type.String(),
  number: () => Type.Number(),
  boolean: () => Type.Boolean(),
  list: () => Type.Array(Type.String()),
};

/** The output a worker reported: the first JSON object in its handoff with every field the step declares, of its kind;
 *  null when there's none. */
export function outputOf(handoff: string, spec: Record<string, OutputKind>): Record<string, unknown> | null {
  const schema = Type.Object(Object.fromEntries(Object.entries(spec).map(([k, kind]) => [k, KIND[kind]()])));
  const r = readReply(schema, { text: handoff });
  if (!r.ok) return null;
  const v = r.value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(spec).map((k) => [k, v[k]]));
}

function newRunId(db: Db): string {
  for (;;) {
    const id = `fr-${randomBytes(4).readUInt32BE(0).toString(36).padStart(6, "0").slice(-6)}`;
    if (!runs.exists(db, { id })) return id;
  }
}

/** A flow's input: what was given, with its defaults for the rest. */
const withDefaults = (f: FlowBody, given: Record<string, string>): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(f.inputs ?? {}).flatMap(([k, v]) => (v.default !== undefined ? [[k, v.default]] : []))),
  ...given,
});

/** The newest version of every flow `body` may run, however deep. */
function pinsFor(db: Db, body: FlowBody, out: Record<string, number> = {}): Record<string, number> {
  for (const name of Object.values(body.steps).flatMap(flowsRun)) {
    if (out[name] !== undefined) continue;
    const f = getFlow(db, name);
    if (!f) continue;
    out[name] = f.version;
    pinsFor(db, f.body, out);
  }
  return out;
}

/** Starts a run of the newest version of `name`, and enters its first step. Only the lead and the person start one. */
export function startRun(db: Db, actor: Actor, name: string, input: RunInput): RunRow {
  const refused = mayChange(actor);
  if (refused) throw new FlowError(refused);
  if (!canQueue(actor)) throw new FlowError("only the lead or the person queues work, and a flow's steps are work");
  const f = getFlow(db, name);
  if (!f) throw new FlowError(`no flow ${name} (radar flow)`);
  if (!input.title.trim()) throw new FlowError('a run needs a title: what it\'s for (--title "…")');
  const bad = inputProblems(name, f.body, input.input ?? {});
  if (bad.length) throw new FlowError(bad.join("; "));
  return tx(db, () => {
    const run = createRun(db, actor, name, f.version, f.body, null, pinsFor(db, f.body), {
      ...input,
      input: withDefaults(f.body, input.input ?? {}),
    });
    enter(db, run, f.body.start);
    return runs.get(db, run.id) as RunRow;
  });
}

function createRun(
  db: Db,
  by: string,
  flow: string,
  version: number,
  body: FlowBody,
  parent: number | null,
  pins: Record<string, number>,
  input: RunInput,
): RunRow {
  const id = newRunId(db);
  runs.insert(db, {
    id,
    flow,
    version,
    body,
    parent,
    title: input.title.trim(),
    brief: input.brief ?? "",
    repo: input.repo ?? null,
    stream: input.stream ?? null,
    by,
    status: "running",
    steps: 0,
    input: input.input ?? {},
    trigger: input.trigger ?? null,
    pins,
    started_at: nowMs(),
  });
  event(db, by, "flow_started", null, {
    run: id,
    flow,
    version,
    title: input.title.trim(),
    ...(parent ? { parent } : {}),
    ...(input.trigger ? { trigger: input.trigger } : {}),
  });
  return runs.get(db, id) as RunRow;
}

/** The run a run's step started it from, or null for a top run. */
function parentRun(db: Db, run: RunRow): RunRow | null {
  const row = run.parent ? steps.get(db, run.parent) : undefined;
  return row ? (runs.get(db, row.run) ?? null) : null;
}

/** The top run above `run` (itself, for a top run), and how deep `run` is under it (1 for a top run). */
function topOf(db: Db, run: RunRow): { top: RunRow; depth: number } {
  let top = run;
  let depth = 1;
  for (let up = parentRun(db, top); up; up = parentRun(db, top)) {
    top = up;
    depth++;
  }
  return { top, depth };
}

/** What a step row runs: its step's definition, or its branch's. */
function specOf(run: RunRow, row: StepRow): (Step | Branch) | undefined {
  const s = run.body.steps[row.step];
  return row.of !== null && row.branch ? s?.parallel?.[row.branch] : s;
}

/** A ticket or flow row's output: saved when it left, else read now from a ticket that has handed back, or the run its
 *  flow step started. */
function outputNow(db: Db, run: RunRow, row: StepRow): Record<string, unknown> | null {
  if (row.output) return row.output;
  if (row.child) {
    const child = runs.get(db, row.child);
    return child ? runOutput(db, child) : null;
  }
  const spec = specOf(run, row);
  if (!row.ticket || !spec?.output || !Object.keys(spec.output).length) return null;
  const t = ticketsTable.get(db, row.ticket);
  return t && !WAITING.includes(t.status) ? outputOf(t.handoff, spec.output) : null;
}

/** Every value a run's steps reported, later ones over earlier: what a flow step that ran it reads as its output. */
export function runOutput(db: Db, run: RunRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of steps.ofRun(db, run.id)) {
    if (run.body.steps[row.step]?.parallel) for (const b of steps.branchesOf(db, row.id)) Object.assign(out, outputNow(db, run, b) ?? {});
    else Object.assign(out, outputNow(db, run, row) ?? {});
  }
  return out;
}

/** The values a step row offers templates: `result`, `state`, `ticket` and its output's fields; an ask's `state` and
 *  `answer`; a parallel step's `state` and each branch's values by its name. */
function valuesOf(db: Db, run: RunRow, row: StepRow): Record<string, unknown> {
  const s = run.body.steps[row.step];
  if (s?.ask) {
    const a = row.ask ? getAsk(db, row.ask) : null;
    return { state: row.left_on ?? "", answer: a?.answer ?? "" };
  }
  if (s?.parallel && row.of === null) {
    const out: Record<string, unknown> = { state: row.left_on ?? "" };
    for (const b of steps.branchesOf(db, row.id)) out[b.branch as string] = valuesOf(db, run, b);
    return out;
  }
  const spec = specOf(run, row);
  const t = row.ticket ? ticketsTable.get(db, row.ticket) : undefined;
  const result = t && spec?.results?.length && !WAITING.includes(t.status) ? resultOf(t.handoff, spec.results) : null;
  return { ...(outputNow(db, run, row) ?? {}), result: result ?? "", state: row.left_on ?? "", ticket: row.ticket ?? "" };
}

/** What templates in a run read: its title, brief and input, each step's values (its latest time through), and today. */
export function contextOf(db: Db, run: RunRow): TemplateContext {
  const values: Record<string, unknown> = {};
  for (const row of steps.ofRun(db, run.id)) values[row.step] = valuesOf(db, run, row);
  return { title: run.title, brief: run.brief, input: run.input, steps: values, now: local(nowMs(), "date") };
}

/** Renders the templates of one step's work; null, with the run stuck, when one names a value that isn't there. */
function renderAll(db: Db, run: RunRow, label: string, ts: Record<string, string>): Record<string, string> | null {
  const ctx = contextOf(db, run);
  const out: Record<string, string> = {};
  const missing: string[] = [];
  for (const [k, t] of Object.entries(ts)) {
    const r = render(t, ctx);
    out[k] = r.text;
    missing.push(...r.missing);
  }
  if (missing.length) {
    stuck(db, run, `${label}: ${[...new Set(missing)].join(", ")} ${missing.length === 1 ? "has" : "have"} no value yet`);
    return null;
  }
  return out;
}

/** What a step that left handed on to the next: its ticket's handoff, an ask's answer, the last handoff in the flow it
 *  ran, or each branch's. */
function handedOn(db: Db, run: RunRow, row: StepRow): string {
  const s = run.body.steps[row.step];
  if (s?.ask && row.ask) {
    const a = getAsk(db, row.ask);
    return a?.status === "answered" ? `${a.answered_by ?? "The person"} answered "${a.question}": ${a.answer ?? ""}` : "";
  }
  if (s?.parallel && row.of === null)
    return steps
      .branchesOf(db, row.id)
      .map((b) => {
        const text = handedOn(db, run, b);
        return text ? `Branch ${b.branch}${b.ticket ? ` (${b.ticket})` : ""}:\n\n${text}` : "";
      })
      .filter(Boolean)
      .join("\n\n");
  if (row.child) {
    const child = runs.get(db, row.child);
    return child ? (lastHandoff(db, child, false)?.handoff ?? "") : "";
  }
  return row.ticket ? (ticketsTable.get(db, row.ticket)?.handoff.trim() ?? "") : "";
}

/** The last thing a step of this run handed on (or, for a run's first step, what the run that started it had). */
function lastHandoff(db: Db, run: RunRow, up = true): { step: string; ticket: string | null; handoff: string } | null {
  for (const s of steps.ofRun(db, run.id).reverse()) {
    if (s.status !== "left") continue;
    const text = handedOn(db, run, s);
    if (text) return { step: s.step, ticket: s.ticket, handoff: text };
  }
  if (!up) return null;
  const above = parentRun(db, run);
  return above ? lastHandoff(db, above) : null;
}

const KIND_WORDS: Record<OutputKind, string> = { string: "text", number: "a number", boolean: "true or false", list: "a list of text" };

/** A ticket's brief: its own words, what the run is for, the step before's handoff, and how to report a result and an
 *  output. */
function briefFor(db: Db, run: RunRow, label: string, title: string, spec: Branch, own: string): string {
  const prev = lastHandoff(db, run);
  const results = spec.results ?? [];
  const output = Object.entries(spec.output ?? {});
  return [
    own.trim(),
    "---",
    `This is step "${title}" (${label}) of the ${run.flow} flow (${run.id}): ${run.title}.`,
    run.brief.trim(),
    prev ? `The step before, ${prev.step}${prev.ticket ? ` (${prev.ticket})` : ""}, handed on:\n\n${prev.handoff}` : "",
    results.length
      ? `How this step comes out decides where the flow goes next. End your handoff with one line naming it: \`Result: <${results.join(" | ")}>\`.`
      : "",
    output.length
      ? `Later steps read values from you. Put them in your handoff as one JSON block:\n\n\`\`\`json\n{${output.map(([k]) => `"${k}": …`).join(", ")}}\n\`\`\`\n\n${output.map(([k, kind]) => `- \`${k}\`: ${KIND_WORDS[kind]}`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Files a step's (or branch's) ticket for row `rowId`; false, with the run stuck, when it can't be filed. */
function fileTicket(db: Db, run: RunRow, rowId: number, label: string, title: string, spec: Branch): boolean {
  const t = spec.ticket as NonNullable<Branch["ticket"]>;
  const r = renderAll(db, run, label, { title: t.title, brief: t.brief ?? "", repo: t.repo ?? "" });
  if (!r) return false;
  try {
    const ticket = createTicket(db, run.by, {
      title: r.title as string,
      brief: briefFor(db, run, label, title, spec, r.brief as string),
      repo: t.repo === undefined ? run.repo : t.repo === null ? null : r.repo || null,
      stream: run.stream,
      role: t.role ?? null,
      stage: t.stage ?? null,
      labels: [...new Set([`flow:${run.flow}`, ...(t.labels ?? [])])],
      status: "todo",
    });
    steps.patch(db, rowId, { ticket: ticket.id });
    event(db, run.by, "flow_step", ticket.id, { run: run.id, step: label });
    return true;
  } catch (e) {
    stuck(db, run, `${label}'s ticket couldn't be filed: ${(e as Error).message}`);
    return false;
  }
}

/** Starts the flow a step (or branch) runs, at the version its top run fixed, for row `rowId`, and enters its first
 *  step; false, with the run stuck, when it can't. */
function startChild(db: Db, run: RunRow, rowId: number, label: string, name: string, inputT: Record<string, string>): boolean {
  if (topOf(db, run).depth >= MAX_DEPTH) {
    stuck(db, run, `${label} would run ${name} more than ${MAX_DEPTH} flows deep`);
    return false;
  }
  const f = getFlow(db, name, run.pins[name]) ?? getFlow(db, name);
  if (!f) {
    stuck(db, run, `${label} runs the ${name} flow, which was removed`);
    return false;
  }
  const given = renderAll(db, run, label, inputT);
  if (!given) return false;
  const bad = inputProblems(label, f.body, given);
  if (bad.length) {
    stuck(db, run, bad.join("; "));
    return false;
  }
  const prev = lastHandoff(db, run);
  const child = createRun(db, run.by, name, f.version, f.body, rowId, run.pins, {
    title: run.title,
    brief: [run.brief.trim(), prev ? `From ${prev.step}${prev.ticket ? ` (${prev.ticket})` : ""}:\n\n${prev.handoff}` : ""]
      .filter(Boolean)
      .join("\n\n"),
    repo: run.repo,
    stream: run.stream,
    input: withDefaults(f.body, given),
  });
  steps.patch(db, rowId, { child: child.id });
  event(db, run.by, "flow_step", null, { run: run.id, step: label, child: child.id });
  enter(db, child, f.body.start);
  return true;
}

/** Counts a step entered in `run` and in its top run; false, with the run stuck, past either's maxSteps. */
function spend(db: Db, run: RunRow, id: string): boolean {
  const { top } = topOf(db, run);
  const own = run.body.maxSteps ?? MAX_STEPS;
  const all = top.body.maxSteps ?? MAX_STEPS;
  if (run.steps >= own) {
    stuck(db, run, `it entered ${run.steps} steps, its most (maxSteps ${own}): ${id} would be the next`);
    return false;
  }
  if (top.id !== run.id && top.steps >= all) {
    stuck(db, run, `its top run ${top.id} entered ${top.steps} steps in all, its most (maxSteps ${all}): ${id} would be the next`);
    return false;
  }
  run.steps += 1;
  runs.patch(db, run.id, { steps: run.steps });
  if (top.id !== run.id) runs.patch(db, top.id, { steps: top.steps + 1 });
  return true;
}

/** Enters step `id` of `run`: files its ticket, starts the flow it runs, starts its branches, or asks its question. A
 *  visit past its maxVisits leaves by its limit exit at once; past maxSteps, or when its work can't start, the run is
 *  stuck instead. */
function enter(db: Db, run: RunRow, id: string): void {
  const s = run.body.steps[id] as Step;
  if (
    s.maxVisits !== undefined &&
    steps.ofRun(db, run.id).filter((r) => r.step === id && !r.left_on?.startsWith(RETRY)).length >= s.maxVisits
  ) {
    const to = s.on[LIMIT] as string;
    steps.insert(db, { run: run.id, step: id, status: "left", left_on: LIMIT, next: to, started_at: nowMs() });
    event(db, run.by, "flow_moved", null, { run: run.id, step: id, on: LIMIT, to });
    if (to.startsWith(END)) end(db, run, to.slice(END.length));
    else enter(db, run, to);
    return;
  }
  if (!spend(db, run, id)) return;
  const row = steps.insert(db, { run: run.id, step: id, status: "running", started_at: nowMs() });
  const title = s.title ?? id;
  if (s.flow) {
    startChild(db, run, row, id, s.flow, s.input ?? {});
    return;
  }
  if (s.ticket) {
    fileTicket(db, run, row, id, title, s);
    return;
  }
  if (s.parallel) {
    event(db, run.by, "flow_step", null, { run: run.id, step: id, branches: Object.keys(s.parallel) });
    for (const [n, b] of Object.entries(s.parallel)) {
      const br = steps.insert(db, { run: run.id, step: id, of: row, branch: n, status: "running", started_at: nowMs() });
      const ok = b.flow
        ? startChild(db, run, br, `${id}.${n}`, b.flow, b.input ?? {})
        : fileTicket(db, run, br, `${id}.${n}`, `${title}: ${n}`, b);
      if (!ok) return;
    }
    return;
  }
  const a = s.ask as NonNullable<Step["ask"]>;
  const r = renderAll(db, run, id, { question: a.question, why: a.why ?? "" });
  if (!r) return;
  try {
    const rec = a.recommend ? a.options.findIndex((o) => o.state === a.recommend) : -1;
    const ask = createAsk(db, run.by as Actor, {
      question: r.question as string,
      why: [r.why, `Step "${title}" of the ${run.flow} flow (${run.id}): ${run.title}. Your answer decides where it goes next.`]
        .filter(Boolean)
        .join("\n\n"),
      options: a.options.map((o) => ({ choice: o.choice, ...(o.cost ? { cost: o.cost } : {}), ...(o.risk ? { risk: o.risk } : {}) })),
      recommend: rec >= 0 ? rec : null,
      for: a.for ?? "person",
      context: [`flow-run:${run.id}`],
    });
    steps.patch(db, row, { ask: ask.id });
    event(db, run.by, "flow_step", null, { run: run.id, step: id, ask: ask.id });
  } catch (e) {
    stuck(db, run, `${id}'s question couldn't be asked: ${(e as Error).message}`);
  }
}

/** The states a ticket or flow row is in now: its ticket's and PR's, with the result its worker reported and no-output
 *  once it handed back; for a flow, the end its run reached, or stuck or stopped. */
function workNow(db: Db, run: RunRow, row: StepRow): string[] {
  if (row.child) {
    const child = runs.get(db, row.child);
    if (!child || child.status === "running") return [];
    return child.status === "ended" ? [child.exit as string] : [child.status];
  }
  if (!row.ticket) return [];
  const t = ticketsTable.get(db, row.ticket);
  if (!t) return ["cancelled"];
  const now = statesOf(db, row.ticket);
  const spec = specOf(run, row);
  if (!WAITING.includes(t.status)) {
    const r = spec?.results?.length ? resultOf(t.handoff, spec.results) : null;
    if (r) now.push(r);
    if (spec?.output && Object.keys(spec.output).length && !outputOf(t.handoff, spec.output)) now.push(NO_OUTPUT);
  }
  return now;
}

/** Whether a ticket or flow row's work is over, from its states now. */
const workOver = (row: StepRow, now: string[]): boolean => (row.child ? now.length > 0 : now.some((x) => ENDED.includes(x)));

/** The states a step is in now (flows.ts stepStates lists what each kind can be in), with timed-out once it has run
 *  past its timeout. */
export function stepNow(db: Db, run: RunRow, row: StepRow): string[] {
  const s = run.body.steps[row.step];
  const now: string[] = [];
  if (s?.parallel) {
    const each = steps.branchesOf(db, row.id).map((b) => {
      const st = workNow(db, run, b);
      return [b.branch as string, workOver(b, st) ? [...st, OVER] : st] as const;
    });
    for (const [n, st] of each) now.push(...st.map((x) => `${n}:${x}`));
    const union = [...new Set(each.flatMap(([, st]) => st))];
    now.push(...union.map((x) => `any:${x}`));
    if (each.length) now.push(...union.filter((x) => each.every(([, st]) => st.includes(x))).map((x) => `all:${x}`));
  } else if (s?.ask) {
    const a = row.ask ? getAsk(db, row.ask) : null;
    if (a?.status === "answered") now.push(a.choice !== null ? (s.ask.options[a.choice]?.state ?? "answered") : "answered");
    else if (a?.status === "withdrawn") now.push("withdrawn");
  } else now.push(...workNow(db, run, row));
  const limit = s?.timeout ? durationMs(s.timeout) : s?.ask ? durationMs(ASK_TIMEOUT) : null;
  if (limit !== null && nowMs() - row.started_at >= limit) now.push(TIMED_OUT);
  return now;
}

/** Whether a step's work is over with nothing more to come: its ticket ended, its flow finished, its question was
 *  answered or withdrawn, every branch is over, or it timed out. */
function stepOver(run: RunRow, row: StepRow, now: string[]): boolean {
  if (now.includes(TIMED_OUT)) return true;
  const s = run.body.steps[row.step];
  if (s?.parallel) return now.includes(`all:${OVER}`);
  if (s?.ask) return now.length > 0;
  return workOver(row, now);
}

/** Moves one run on as far as it goes now: true when anything changed. */
function advanceRun(db: Db, run: RunRow, wc?: WorkerCtx): boolean {
  const cur = steps.current(db, run.id);
  if (!cur) return false;
  const def = run.body.steps[cur.step];
  if (!def) return false;
  const now = stepNow(db, run, cur);
  // A retry comes before the exits: the step runs again, with new work, while it has retries left.
  const again = def.retry?.on.find((x) => now.includes(x));
  if (again && steps.ofRun(db, run.id).filter((r) => r.step === cur.step && r.left_on?.startsWith(RETRY)).length < (def.retry?.max ?? 0)) {
    tx(db, () => {
      close(db, run, cur, `${RETRY}${again}`, cur.step, `it retries on ${again}`, wc);
      event(db, run.by, "flow_retried", cur.ticket, { run: run.id, step: cur.step, on: again });
      enter(db, run, cur.step);
    });
    return true;
  }
  const over = stepOver(run, cur, now);
  const exit =
    Object.entries(def.on).find(([state]) => state !== OTHERWISE && now.includes(state)) ??
    (over && def.on[OTHERWISE] ? ([OTHERWISE, def.on[OTHERWISE]] as const) : undefined);
  if (!exit) {
    if (!over) return false;
    tx(db, () => {
      close(db, run, cur, now.join(","), null, `it has no exit for ${now.join(", ")}`, wc);
      stuck(db, run, `${cur.step} ended ${now.join(", ")}${cur.ticket ? ` (${cur.ticket})` : ""}, and it has no exit for that`);
    });
    return true;
  }
  const [state, to] = exit;
  tx(db, () => {
    close(db, run, cur, state, to, `it left on ${state}`, wc);
    event(db, run.by, "flow_moved", cur.ticket, { run: run.id, step: cur.step, on: state, to });
    if (to.startsWith(END)) end(db, run, to.slice(END.length));
    else enter(db, run, to);
  });
  return true;
}

/** Cancels a branch's ticket that the step moved on without: one waiting is cancelled; one a worker has is asked to
 *  stop and hand it back cancelled, when the conductor's context is here to do it. One handed back is left. */
function cancelAbandoned(db: Db, run: RunRow, ticket: string, why: string, wc?: WorkerCtx): void {
  const t = ticketsTable.get(db, ticket);
  if (!t) return;
  const reason = `the ${run.flow} flow (${run.id}) moved on without it: ${why}`;
  if (t.status === "todo" || t.status === "backlog") setStatus(db, run.by as Actor, ticket, "cancelled", { reason });
  else if (t.status === "in_progress" && wc) handBackClaimed(wc, run.by as Actor, ticket, "cancelled", { handoff: reason });
}

/** Leaves a step row: keeps its output, closes what's still open under it (a branch's or a timed-out step's flow is
 *  stopped, a branch's waiting ticket cancelled, an unanswered question withdrawn), and marks research that handed back
 *  done, its handoff having gone on. */
function close(db: Db, run: RunRow, row: StepRow, leftOn: string, next: string | null, why: string, wc?: WorkerCtx): void {
  const s = run.body.steps[row.step];
  if (s?.parallel && row.of === null)
    for (const b of steps.branchesOf(db, row.id)) {
      if (b.status !== "running") continue;
      const st = workNow(db, run, b);
      close(db, run, b, st.join(","), null, why, wc);
      if (b.ticket && !workOver(b, st)) cancelAbandoned(db, run, b.ticket, why, wc);
    }
  const output = row.of === null && s?.parallel ? null : outputNow(db, run, row);
  steps.patch(db, row.id, { status: "left", left_on: leftOn, next, ended_at: nowMs(), ...(output ? { output } : {}) });
  const child = row.child ? runs.get(db, row.child) : undefined;
  if (child?.status === "running") stopTree(db, run.by as Actor, child, `the ${run.flow} flow's step ${row.step} moved on: ${why}`);
  const ask = row.ask ? getAsk(db, row.ask) : null;
  if (ask?.status === "open") withdrawAsk(db, run.by as Actor, ask.id, `the ${run.flow} flow (${run.id}) moved on: ${why}`);
  const t = row.ticket ? ticketsTable.get(db, row.ticket) : undefined;
  if (t && t.status === "review" && !t.repo && statesOf(db, t.id).includes("handed-back"))
    setStatus(db, run.by as Actor, t.id, "done", { reason: `the ${run.flow} flow (${run.id}) took its handoff on (${why})` });
}

function end(db: Db, run: RunRow, exit: string): void {
  runs.patch(db, run.id, { status: "ended", exit, ended_at: nowMs() });
  event(db, run.by, "flow_ended", null, {
    run: run.id,
    flow: run.flow,
    title: run.title,
    exit,
    ...(run.parent ? { parent: run.parent } : {}),
  });
}

function stuck(db: Db, run: RunRow, why: string): void {
  runs.patch(db, run.id, { status: "stuck", why, ended_at: nowMs() });
  event(db, run.by, "flow_stuck", null, {
    run: run.id,
    flow: run.flow,
    title: run.title,
    why,
    ...(run.parent ? { parent: run.parent } : {}),
  });
}

/** Stops a run and every run under it (a flow step's, a branch's), withdrawing their open questions. Tickets are left
 *  as they are. */
function stopTree(db: Db, actor: Actor, run: RunRow, why: string): void {
  const cur = steps.current(db, run.id);
  runs.patch(db, run.id, { status: "stopped", why, ended_at: nowMs() });
  event(db, actor, "flow_stopped", null, { run: run.id, flow: run.flow, why });
  if (!cur) return;
  for (const r of [cur, ...steps.branchesOf(db, cur.id)]) {
    if (r.status === "running") steps.patch(db, r.id, { status: "left", left_on: "stopped", ended_at: nowMs() });
    const child = r.child ? runs.get(db, r.child) : undefined;
    if (child?.status === "running") stopTree(db, actor, child, why);
    const ask = r.ask ? getAsk(db, r.ask) : null;
    if (ask?.status === "open") withdrawAsk(db, actor, ask.id, `the ${run.flow} flow (${run.id}) was stopped: ${why}`);
  }
}

/** Stops a run, and every run under it. Their tickets are left as they are: cancel any that shouldn't go on. */
export function stopRun(db: Db, actor: Actor, id: string, why: string): RunRow {
  const refused = mayChange(actor);
  if (refused) throw new FlowError(refused);
  if (!why.trim()) throw new FlowError('say why (--why "…")');
  const run = runs.get(db, id);
  if (!run) throw new FlowError(`no run ${id} (radar flow runs)`);
  if (run.status !== "running")
    throw new FlowError(`${id} isn't running: it ${run.status === "ended" ? `ended at ${run.exit}` : `is ${run.status}`}`);
  tx(db, () => stopTree(db, actor, run, why.trim()));
  return runs.get(db, id) as RunRow;
}

/** Starts a stuck top run again, once what was wrong is fixed: it enters `at` (by default the step it got stuck at)
 *  afresh, with its step count back to nothing. With `latest`, it moves to its flow's newest version first (the step
 *  must still be there), and its pins to the newest versions. */
export function resumeRun(db: Db, actor: Actor, id: string, o: { at?: string; latest?: boolean; why: string }): RunRow {
  const refused = mayChange(actor);
  if (refused) throw new FlowError(refused);
  if (!o.why.trim()) throw new FlowError('say why (--why "…"): what was fixed');
  const run = runs.get(db, id);
  if (!run) throw new FlowError(`no run ${id} (radar flow runs)`);
  if (run.status !== "stuck")
    throw new FlowError(`${id} isn't stuck: it ${run.status === "ended" ? `ended at ${run.exit}` : `is ${run.status}`}`);
  if (run.parent) throw new FlowError(`${id} runs under another run: resume its top run (radar flow run ${id} shows it)`);
  const f = o.latest ? getFlow(db, run.flow) : null;
  if (o.latest && !f) throw new FlowError(`${run.flow} was removed: there's no newest version to move to`);
  const body = f?.body ?? run.body;
  const last = steps.ofRun(db, run.id).at(-1);
  const at = o.at ?? last?.step ?? body.start;
  if (!body.steps[at])
    throw new FlowError(`${run.flow}${f ? ` v${f.version}` : ""} has no step ${at} (its steps: ${Object.keys(body.steps).join(", ")})`);
  return tx(db, () => {
    for (const r of steps.ofRun(db, run.id).filter((x) => x.status === "running"))
      steps.patch(db, r.id, { status: "left", left_on: "resumed", ended_at: nowMs() });
    runs.patch(db, run.id, {
      status: "running",
      why: null,
      ended_at: null,
      steps: 0,
      ...(f ? { body: f.body, version: f.version, pins: pinsFor(db, f.body) } : {}),
    });
    event(db, actor, "flow_resumed", null, { run: run.id, flow: run.flow, at, why: o.why.trim(), ...(f ? { version: f.version } : {}) });
    enter(db, runs.get(db, run.id) as RunRow, at);
    return runs.get(db, run.id) as RunRow;
  });
}

/** Moves every running run on, deepest first in effect: a run whose step's flow just ended moves in the same pass.
 *  `wc` (the conductor's) lets a parallel step stop a branch's running ticket. Returns how many moves it made. */
export function advanceFlows(db: Db, wc?: WorkerCtx): number {
  let moves = 0;
  for (let pass = 0; pass < 10; pass++) {
    let moved = false;
    for (const run of runs.running(db)) if (advanceRun(db, run, wc)) moved = true;
    if (!moved) break;
    moves++;
  }
  return moves;
}

/** Where a run is now: the step it's on, its branches, and the states that hold for it. */
export function runNow(db: Db, run: RunRow): { step: StepRow; states: string[]; branches: StepRow[] } | null {
  const cur = steps.current(db, run.id);
  return cur ? { step: cur, states: stepNow(db, run, cur), branches: steps.branchesOf(db, cur.id) } : null;
}
