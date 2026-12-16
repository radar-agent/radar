// Flows: work in steps that follow each other by state (docs/ARCHITECTURE.md, "Flows"). A flow is a graph of steps;
// each step files a ticket (an agent's or a script role's work, gated, PR'd and shepherded like any other), runs
// another flow, runs several of those at once (parallel), or asks the person a question; it leaves by the first of its
// exits whose state holds: one of its ticket's states, its PR's, a result its worker reports, the end another flow
// reached, the answer chosen, or how its branches stand. A flow's ends are what it hands back to a flow that runs it, so
// flows nest as deep as they're written. Which states a step may leave by comes from the work types
// (src/prs/work-types.ts): a flow that names a state its step can't be in is refused when it's saved. Every change is a
// version, kept with who made it and why; the lead and the person change them, a flow the person locks only the
// person, and only the lead and the person start one (triggers start runs as whoever saved them).

import { Value } from "typebox/value";
import { type Actor, type Db, event, tx } from "../data/db.ts";
import * as reposTable from "../data/tables/repos.ts";
import { isPerson } from "../lib/actor.ts";
import type { Home } from "../lib/home.ts";
import { scheduleProblem } from "../lib/schedule.ts";
import { nowMs } from "../lib/time.ts";
import { PR_WORK, TICKET_WORK } from "../prs/work-types.ts";
import { loadRole } from "../roles/roles.ts";
import { unfit } from "../tasks/stage-roles.ts";
import { STAGE, stageDef } from "../tasks/stages.ts";
import { isLead } from "../tasks/tickets.ts";
import * as locks from "./data/flow-locks.ts";
import * as versions from "./data/flow-versions.ts";
import { type Branch, FlowBody, type Step, type Trigger } from "./data/flow-versions.ts";
import { refs } from "./template.ts";

export type { Branch, Step, Trigger };
export { FlowBody };
export type Flow = { name: string; version: number; body: FlowBody; by: string; at: number; why: string };

export class FlowError extends Error {
  override name = "FlowError";
}

const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
const STATE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const END = "end:";
/** How many steps one run enters, loops included, when its flow doesn't say. */
export const MAX_STEPS = 25;
/** The states a flow step leaves by besides the ends its flow reaches: the run it started got stuck, or was stopped. */
export const RUN_STATES = ["stuck", "stopped"];
/** A step with a timeout that ran past it. */
export const TIMED_OUT = "timed-out";
/** A ticket step that declares an output, whose work ended without a JSON block that fits it. */
export const NO_OUTPUT = "no-output";
/** An ask step answered in words rather than with an option, or withdrawn. */
export const ASK_STATES = ["answered", "withdrawn"];
/** A parallel branch whose work is over, however it ended. */
export const OVER = "over";
/** A step visited as often as its maxVisits allows: the next visit leaves by this instead of running. */
export const LIMIT = "limit";
/** The exit taken when the step's work is over and no other exit holds. */
export const OTHERWISE = "otherwise";
/** How long an ask step waits for its answer when it doesn't say. */
export const ASK_TIMEOUT = "3d";
/** How deep flows run inside flows. */
export const MAX_DEPTH = 10;
const RESERVED = [TIMED_OUT, NO_OUTPUT, OVER, LIMIT, OTHERWISE, ...ASK_STATES, ...RUN_STATES];
const DURATION = /^(\d+)(m|h|d|w)$/;
/** A duration (`30m`, `6h`, `2d`, `1w`) in ms, or null. */
export function durationMs(d: string): number | null {
  const m = DURATION.exec(d.trim());
  return m ? Number(m[1]) * ({ m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const)[m[2] as "m"] : null;
}
/** A trigger's runs a day, when it doesn't say. */
export const TRIGGER_MAX = 10;
const FIELD = /^[a-z][a-z0-9_]{0,31}$/;

export const getFlow = (db: Db, name: string, version?: number): Flow | null => {
  const v = version ? versions.get(db, name, version) : versions.latest(db, name);
  return v?.body ? { ...v, body: v.body } : null;
};
export const listFlows = (db: Db): Flow[] => versions.newest(db).flatMap((v) => (v.body ? [{ ...v, body: v.body }] : []));
export const versionsOf = (db: Db, name: string) => versions.of(db, name);

/** Who may change flows and start them: the person and the lead, and a flow the person locked only the person. A worker
 *  says what it would change in its handoff. */
export function mayChange(actor: Actor, db?: Db, name?: string): string | null {
  if (isPerson(actor)) return null;
  if (!isLead(actor)) return "flows are the lead's and the person's to change and start: say what you'd change, and why, in your handoff";
  const lock = db && name ? locks.get(db, name) : undefined;
  return lock ? `${name} is locked: only the person changes it (they unlock it with radar flow unlock ${name})` : null;
}

export const isLocked = (db: Db, name: string): boolean => Boolean(locks.get(db, name));

/** Locks or unlocks a flow: the person's alone. */
export function setLocked(db: Db, actor: Actor, name: string, locked: boolean): void {
  if (!isPerson(actor)) throw new FlowError("locking a flow is the person's: tell them what you'd lock, and why");
  if (!getFlow(db, name)) throw new FlowError(`no flow ${name} (radar flow)`);
  if (locked === isLocked(db, name)) throw new FlowError(`${name} is ${locked ? "locked" : "unlocked"} already`);
  tx(db, () => {
    if (locked) locks.insert(db, { name, by: actor, at: nowMs() });
    else locks.remove(db, name);
    event(db, actor, locked ? "flow_locked" : "flow_unlocked", null, { name });
  });
}

/** Every flow a step runs: its own, or its branches'. */
export const flowsRun = (s: Step): string[] => [
  ...(s.flow ? [s.flow] : []),
  ...Object.values(s.parallel ?? {}).flatMap((b) => (b.flow ? [b.flow] : [])),
];

/** The ends a flow reaches (`end:<name>` targets), in the order written: what a step that runs it may leave by. */
export const endsOf = (b: FlowBody): string[] => [
  ...new Set(
    Object.values(b.steps)
      .flatMap((s) => Object.values(s.on))
      .filter((t) => t.startsWith(END))
      .map((t) => t.slice(END.length)),
  ),
];

/** What a step does, in words: `ticket "Build it" as coder`, `flow review-and-merge`, `parallel: docs, tests`. */
export const doesText = (s: Step | Branch): string => {
  if ("parallel" in s && s.parallel)
    return `parallel: ${Object.entries(s.parallel)
      .map(([n, b]) => `${n} (${doesText(b)})`)
      .join(", ")}`;
  if ("ask" in s && s.ask) return `ask ${s.ask.for === "lead" ? "the lead" : "the person"} "${s.ask.question}"`;
  return s.flow
    ? `flow ${s.flow}`
    : `ticket "${s.ticket?.title ?? ""}"${s.ticket?.role ? ` as ${s.ticket.role}` : ""}${s.ticket?.stage ? ` (${s.ticket.stage})` : ""}`;
};

/** A step's kind: what it runs. */
export const kindOf = (s: Step): "ticket" | "flow" | "parallel" | "ask" =>
  s.parallel ? "parallel" : s.ask ? "ask" : s.flow ? "flow" : "ticket";

const EMPTY: FlowBody = { title: "", about: "", start: "", steps: {} };

/** The states a branch (or a ticket or flow step) may be in: a ticket's, its PR's, the results its worker may report
 *  and no-output when it declares an output; a flow's ends, and stuck or stopped. */
export function branchStates(b: Branch, flows: (name: string) => FlowBody | null): string[] {
  if (b.flow) return [...endsOf(flows(b.flow) ?? EMPTY), ...RUN_STATES];
  return [
    ...TICKET_WORK.states.map((x) => x.id),
    ...PR_WORK.states.map((x) => x.id),
    ...(b.results ?? []),
    ...(b.output && Object.keys(b.output).length ? [NO_OUTPUT] : []),
  ];
}

/** The states a step may leave by: a ticket or flow step's (branchStates); an ask's options, answered and withdrawn; a
 *  parallel step's `<branch>:<state>`, `any:<state>` (some branch) and `all:<state>` (every branch), where a branch is
 *  also `over` once its work is; and timed-out, for a step with a timeout. `flows` reads another flow by name. */
export function stepStates(s: Step, flows: (name: string) => FlowBody | null): string[] {
  const out: string[] = [];
  if (s.parallel) {
    const each = Object.entries(s.parallel).map(([n, b]) => [n, [...branchStates(b, flows), OVER]] as const);
    for (const [n, st] of each) out.push(...st.map((x) => `${n}:${x}`));
    const union = [...new Set(each.flatMap(([, st]) => st))];
    out.push(...union.map((x) => `any:${x}`));
    out.push(...union.filter((x) => each.every(([, st]) => st.includes(x))).map((x) => `all:${x}`));
  } else if (s.ask) out.push(...s.ask.options.map((o) => o.state), ...ASK_STATES);
  else out.push(...branchStates(s, flows));
  if (s.timeout || s.ask) out.push(TIMED_OUT);
  if (s.maxVisits) out.push(LIMIT);
  return out;
}

/** The states a step's work can end in that none of its exits names, when it has no `otherwise`: each a way a run of
 *  it would stop as stuck. Parallel steps are left out (their states combine). */
export function gaps(db: Db, name: string, b: FlowBody): string[] {
  const read = (n: string): FlowBody | null => (n === name ? b : (getFlow(db, n)?.body ?? null));
  const out: string[] = [];
  for (const [id, s] of Object.entries(b.steps)) {
    if (s.on[OTHERWISE] || s.parallel) continue;
    const ends = s.ask
      ? [...s.ask.options.map((o) => o.state), ...ASK_STATES, TIMED_OUT]
      : s.flow
        ? [...endsOf(read(s.flow) ?? EMPTY), ...RUN_STATES]
        : ["done", "cancelled"];
    const open = ends.filter((x) => !s.on[x]);
    if (open.length) out.push(`${id}: no exit for ${open.join(", ")}`);
  }
  return out;
}

/** What's wrong with the templates in `t` (where), given the flow: each reference names something it has. */
function templateProblems(where: string, t: string | undefined, b: FlowBody, self: string | null, scope: "step" | "trigger"): string[] {
  const out: string[] = [];
  for (const r of refs(t ?? "")) {
    const [head, a, f, g] = r;
    const shown = `{${r.join(".")}}`;
    if (scope === "trigger") {
      if (head !== "event" && head !== "now") out.push(`${where}: ${shown}: a trigger's templates use {event.<field>} and {now}`);
      continue;
    }
    if (head === "title" || head === "brief" || head === "now") continue;
    if (head === "input") {
      if (!a || !b.inputs?.[a])
        out.push(`${where}: ${shown}: the flow has no input ${a ?? ""} (its inputs: ${Object.keys(b.inputs ?? {}).join(", ") || "none"})`);
      continue;
    }
    if (head !== "steps") {
      out.push(`${where}: ${shown}: a template uses {title}, {brief}, {now}, {input.<name>} or {steps.<id>.<field>}`);
      continue;
    }
    const st = a ? b.steps[a] : undefined;
    if (!st) {
      out.push(`${where}: ${shown}: no step ${a ?? ""}`);
      continue;
    }
    if (a === self) out.push(`${where}: ${shown}: a step can't read its own values before it runs`);
    const own = (x: Branch | Step, field: string | undefined, kind: string) => {
      const fields = ["result", "state", "ticket", ...Object.keys(x.output ?? {})];
      if (kind === "flow") return; // a flow's values are whatever its steps reported
      if (!field || !fields.includes(field)) out.push(`${where}: ${shown}: ${a} has ${fields.join(", ")}`);
    };
    if (st.ask) {
      if (!f || !["state", "answer"].includes(f)) out.push(`${where}: ${shown}: an ask step has state and answer`);
    } else if (st.parallel) {
      const br = f ? st.parallel[f] : undefined;
      if (!br) out.push(`${where}: ${shown}: ${a}'s branches are ${Object.keys(st.parallel).join(", ")}`);
      else own(br, g, br.flow ? "flow" : "ticket");
    } else own(st, f, st.flow ? "flow" : "ticket");
  }
  return out;
}

/** What's wrong with a ticket or a flow to run (a step's, or a branch's). */
function runProblems(db: Db, home: Home, where: string, x: Branch, read: (n: string) => FlowBody | null): string[] {
  const out: string[] = [];
  if (Boolean(x.ticket) === Boolean(x.flow)) return [`${where}: files a ticket or runs a flow, one of the two`];
  if (x.ticket) {
    const t = x.ticket;
    if (!t.title?.trim()) out.push(`${where}: its ticket needs a title`);
    const stage = t.stage ?? null;
    if (stage && !stageDef(stage)) out.push(`${where}: no stage ${stage}`);
    if (stage && [STAGE.prRound, STAGE.prReview, STAGE.stepback, STAGE.gateReview, STAGE.gateVerify].includes(stage as never))
      out.push(`${where}: ${stage} is Radar's own (it files those itself); a step's ticket is build, research, plan or a module's stage`);
    if (t.role) {
      try {
        loadRole(home, t.role);
        const why = unfit(home, stage ?? (t.repo === null ? STAGE.research : STAGE.build), t.role);
        if (why) out.push(`${where}: ${why}`);
      } catch (e) {
        out.push(`${where}: ${(e as Error).message}`);
      }
    }
    if (t.repo && !t.repo.includes("{") && !reposTable.exists(db, { name: t.repo }))
      out.push(`${where}: no repo ${t.repo} (radar repo list)`);
    for (const r of x.results ?? []) {
      if (!STATE.test(r)) out.push(`${where}: a result is lowercase letters, digits and dashes, not "${r}"`);
      if ([...TICKET_WORK.states, ...PR_WORK.states].some((s) => s.id === r) || RESERVED.includes(r))
        out.push(`${where}: ${r} is already a state: name the result something else`);
    }
    for (const k of Object.keys(x.output ?? {}))
      if (!FIELD.test(k)) out.push(`${where}: an output's name is lowercase letters, digits and underscores, not "${k}"`);
    if (x.input) out.push(`${where}: only a flow takes input; a ticket's brief can use templates`);
  } else if (x.flow) {
    if (x.results?.length || x.output)
      out.push(`${where}: a flow reports by its ends and its steps' outputs; results and output are a ticket's`);
    const child = read(x.flow);
    if (!child) out.push(`${where}: no flow ${x.flow} (radar flow)`);
    else out.push(...inputProblems(where, child, x.input ?? {}));
  }
  return out;
}

/** What's wrong with the input given a flow: names it has, and every one without a default given. */
export function inputProblems(where: string, f: FlowBody, given: Record<string, string>): string[] {
  const out: string[] = [];
  const have = f.inputs ?? {};
  for (const k of Object.keys(given))
    if (!have[k]) out.push(`${where}: ${f.title || "the flow"} has no input ${k} (its inputs: ${Object.keys(have).join(", ") || "none"})`);
  for (const [k, v] of Object.entries(have))
    if (v.default === undefined && given[k] === undefined) out.push(`${where}: give input ${k}${v.about ? ` (${v.about})` : ""}`);
  return out;
}

function triggerProblems(db: Db, i: number, tr: Trigger, b: FlowBody, name: string): string[] {
  const where = `trigger ${i + 1}`;
  const out: string[] = [];
  if (Boolean(tr.schedule) === Boolean(tr.event)) return [`${where}: a schedule or an event, one of the two`];
  if (tr.schedule) {
    const bad = scheduleProblem(tr.schedule);
    if (bad) out.push(`${where}: ${bad}`);
    if (tr.where) out.push(`${where}: where goes with an event`);
  }
  if (tr.event) {
    if (!/^[a-z][a-z_]{1,47}$/.test(tr.event)) out.push(`${where}: an event is its kind in the log, such as created or flow_ended`);
    if (tr.event.startsWith("flow_") && tr.where?.flow === name)
      out.push(`${where}: it would start ${name} from its own runs: trigger on another flow's events`);
    for (const [k, v] of Object.entries(tr.where ?? {}))
      for (const x of Array.isArray(v) ? v : [v])
        if (x.startsWith("~"))
          try {
            new RegExp(x.slice(1));
          } catch (e) {
            out.push(`${where}: where ${k}: ${(e as Error).message}`);
          }
  }
  if (!tr.title?.trim()) out.push(`${where}: a run needs a title ("title": "{event.title}")`);
  if (tr.max !== undefined && !(Number.isInteger(tr.max) && tr.max >= 1 && tr.max <= 100)) out.push(`${where}: max is 1 to 100 runs a day`);
  if (tr.repo && !tr.repo.includes("{") && !reposTable.exists(db, { name: tr.repo })) out.push(`${where}: no repo ${tr.repo}`);
  for (const t of [tr.title, tr.brief, tr.repo, tr.stream, ...Object.values(tr.input ?? {})])
    out.push(...templateProblems(where, t, b, null, "trigger"));
  out.push(...inputProblems(where, b, tr.input ?? {}));
  return out;
}

/** What's wrong with a flow, or nothing: it starts at a step it has; each step files a ticket or runs a flow (not
 *  both), with a role and stage that exist and fit, in a repo Radar has; each exit names a state the step can be in
 *  and goes to a step or an end; every step can be reached; and the flows it runs exist and never run it back. */
export function problems(db: Db, home: Home, name: string, b: FlowBody): string[] {
  const out: string[] = [];
  const read = (n: string): FlowBody | null => (n === name ? b : (getFlow(db, n)?.body ?? null));
  if (!b.title?.trim()) out.push("a flow needs a title");
  const ids = Object.keys(b.steps ?? {});
  if (!ids.length) out.push("a flow needs at least one step");
  if (!b.steps?.[b.start]) out.push(`it starts at ${b.start || "(nothing)"}, which isn't one of its steps (${ids.join(", ")})`);
  if (b.maxSteps !== undefined && !(Number.isInteger(b.maxSteps) && b.maxSteps >= 1 && b.maxSteps <= 200))
    out.push("maxSteps is a whole number from 1 to 200");
  for (const [k, v] of Object.entries(b.inputs ?? {})) {
    if (!FIELD.test(k)) out.push(`input "${k}": a name is lowercase letters, digits and underscores`);
    if (v.default !== undefined && typeof v.default !== "string") out.push(`input ${k}: a default is text`);
  }
  for (const [id, s] of Object.entries(b.steps ?? {})) {
    if (!STATE.test(id) || id === "all" || id === "any")
      out.push(`step "${id}": a step's id is lowercase letters, digits and dashes (not all or any)`);
    const kinds = [s.ticket, s.flow, s.parallel, s.ask].filter(Boolean).length;
    if (kinds !== 1) {
      out.push(`${id}: a step files a ticket, runs a flow, runs branches in parallel or asks: one of the four`);
      continue;
    }
    if (s.parallel) {
      const names = Object.keys(s.parallel);
      if (names.length < 2) out.push(`${id}: a parallel step has two branches or more`);
      for (const [n, br] of Object.entries(s.parallel)) {
        if (!STATE.test(n) || n === "all" || n === "any")
          out.push(`${id}: a branch's name is lowercase letters, digits and dashes (not all or any)`);
        out.push(...runProblems(db, home, `${id}.${n}`, br, read));
        for (const t of [br.ticket?.title, br.ticket?.brief, ...Object.values(br.input ?? {})])
          out.push(...templateProblems(`${id}.${n}`, t, b, id, "step"));
      }
      if (s.results?.length || s.output) out.push(`${id}: a parallel step's results and outputs are its branches'`);
    } else if (s.ask) {
      const a = s.ask;
      if (!a.question?.trim()) out.push(`${id}: an ask needs a question`);
      if (!a.options?.length || a.options.length > 9) out.push(`${id}: an ask offers 1 to 9 options`);
      const seen = new Set<string>();
      for (const o of a.options ?? []) {
        if (!STATE.test(o.state) || RESERVED.includes(o.state))
          out.push(`${id}: an option's state is lowercase letters, digits and dashes, not "${o.state}"`);
        if (seen.has(o.state)) out.push(`${id}: two options leave by ${o.state}`);
        seen.add(o.state);
        if (!o.choice?.trim()) out.push(`${id}: option ${o.state} needs a choice: what the person picks`);
      }
      if (a.recommend && !seen.has(a.recommend)) out.push(`${id}: it recommends ${a.recommend}, which isn't one of its options`);
      if (s.results?.length || s.output) out.push(`${id}: an ask is left by the option chosen; results and output are a ticket's`);
      for (const t of [a.question, a.why]) out.push(...templateProblems(id, t, b, id, "step"));
    } else {
      out.push(...runProblems(db, home, id, s, read));
      for (const t of [s.ticket?.title, s.ticket?.brief, ...Object.values(s.input ?? {})])
        out.push(...templateProblems(id, t, b, id, "step"));
    }
    if (s.timeout !== undefined && durationMs(s.timeout) === null) out.push(`${id}: a timeout is a duration: 30m, 6h, 2d or 1w`);
    const can = stepStates(s, read);
    if (!Object.keys(s.on ?? {}).length) out.push(`${id}: it has no exits (on: {"<state>": "<step or end:name>"})`);
    if (s.retry) {
      if (!s.ticket && !s.flow) out.push(`${id}: only a ticket or flow step retries`);
      if (!(Number.isInteger(s.retry.max) && s.retry.max >= 1 && s.retry.max <= 5)) out.push(`${id}: retry's max is 1 to 5`);
      for (const x of s.retry.on ?? []) if (!can.includes(x)) out.push(`${id}: it retries on ${x}, which it's never in`);
    }
    if (s.maxVisits !== undefined) {
      if (!(Number.isInteger(s.maxVisits) && s.maxVisits >= 1 && s.maxVisits <= 50)) out.push(`${id}: maxVisits is 1 to 50`);
      if (!s.on?.[LIMIT]) out.push(`${id}: with maxVisits it needs a limit exit: where a visit past it goes`);
    }
    for (const [state, to] of Object.entries(s.on ?? {})) {
      if (state !== OTHERWISE && !can.includes(state))
        out.push(`${id}: it's never in state ${state} (it can be ${can.slice(0, 60).join(", ")}${can.length > 60 ? ", …" : ""})`);
      if (to.startsWith(END)) {
        if (!STATE.test(to.slice(END.length))) out.push(`${id}: an end is end:<name>, in lowercase letters, digits and dashes`);
      } else if (!b.steps[to]) out.push(`${id}: on ${state} it goes to ${to}, which isn't a step (or end:<name>)`);
    }
  }
  (b.triggers ?? []).forEach((tr, i) => {
    out.push(...triggerProblems(db, i, tr, b, name));
  });
  // Every step reachable from the start.
  if (b.steps?.[b.start]) {
    const seen = new Set<string>();
    const walk = (id: string) => {
      if (seen.has(id) || !b.steps[id]) return;
      seen.add(id);
      for (const to of Object.values(b.steps[id]?.on ?? {})) walk(to);
    };
    walk(b.start);
    const lost = ids.filter((i) => !seen.has(i));
    if (lost.length) out.push(`no exit leads to ${lost.join(", ")}`);
  }
  // No flow runs itself, however deep.
  const path = (n: string, trail: string[]): string | null => {
    const body = read(n);
    for (const f of Object.values(body?.steps ?? {}).flatMap(flowsRun)) {
      if (f === name || trail.includes(f)) return [...trail, n, f].join(" → ");
      const got = path(f, [...trail, n]);
      if (got) return got;
    }
    return null;
  };
  const loop = path(name, []);
  if (loop) out.push(`it would run itself: ${loop}`);
  const depth = (n: string, d: number): number =>
    d > MAX_DEPTH
      ? d
      : Math.max(
          d,
          ...Object.values(read(n)?.steps ?? {})
            .flatMap(flowsRun)
            .map((f) => depth(f, d + 1)),
        );
  if (!loop && depth(name, 1) > MAX_DEPTH) out.push(`flows run more than ${MAX_DEPTH} deep under it`);
  if (!endsOf(b).length) out.push("no exit reaches an end (end:<name>): a run of it could never finish");
  return out;
}

/** Saves a flow as a new version. Refused when `actor` may not, when nothing changes, or when it has problems. */
export function setFlow(db: Db, home: Home, actor: Actor, name: string, body: FlowBody, why: string): Flow {
  if (!NAME.test(name)) throw new FlowError("a flow's name is lowercase letters, digits and dashes, up to 32");
  if (!why.trim()) throw new FlowError('say why (--why "…"): its history keeps it, and the next change reads it');
  const refused = mayChange(actor, db, name);
  if (refused) throw new FlowError(refused);
  const clean: FlowBody = { ...body, about: body.about ?? "" };
  const was = getFlow(db, name);
  if (was && JSON.stringify(was.body) === JSON.stringify(clean)) throw new FlowError(`that's ${name} as it is already`);
  const bad = problems(db, home, name, clean);
  if (bad.length) throw new FlowError(`${name} not saved: ${bad.join("; ")}`);
  return tx(db, () => {
    const version = (versions.latest(db, name)?.version ?? 0) + 1;
    versions.insert(db, { name, version, body: clean, by: actor, at: nowMs(), why: why.trim() });
    event(db, actor, "flow_changed", null, { name, version, why: why.trim(), ...(was ? {} : { created: true }) });
    return getFlow(db, name) as Flow;
  });
}

/** Removes a flow: no new run starts; runs under way finish as they started. Its versions stay. */
export function removeFlow(db: Db, actor: Actor, name: string, why: string): void {
  const refused = mayChange(actor, db, name);
  if (refused) throw new FlowError(refused);
  const was = getFlow(db, name);
  if (!was) throw new FlowError(`no flow ${name} (radar flow)`);
  if (!why.trim()) throw new FlowError('say why (--why "…")');
  const using = listFlows(db).filter((f) => f.name !== name && Object.values(f.body.steps).some((s) => flowsRun(s).includes(name)));
  if (using.length)
    throw new FlowError(`${using.map((f) => f.name).join(", ")} run${using.length === 1 ? "s" : ""} ${name}: change them first`);
  tx(db, () => {
    versions.insert(db, { name, version: was.version + 1, body: null, by: actor, at: nowMs(), why: why.trim() });
    event(db, actor, "flow_removed", null, { name, version: was.version, why: why.trim() });
  });
}

/** Parses a flow written as JSON, with what's wrong with its shape in words. */
export function parseFlow(text: string): FlowBody {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new FlowError(`a flow is JSON: ${(e as Error).message}`);
  }
  const b = v as Partial<FlowBody>;
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new FlowError("a flow is a JSON object: {title, about, start, steps}");
  if (typeof b.start !== "string") throw new FlowError('a flow names its first step: "start": "<step id>"');
  if (!b.steps || typeof b.steps !== "object" || Array.isArray(b.steps))
    throw new FlowError('a flow\'s steps are an object: "steps": {"<id>": {"ticket": {…} or "flow": "<name>", "on": {…}}}');
  for (const [id, s] of Object.entries(b.steps)) {
    if (!s || typeof s !== "object") throw new FlowError(`step ${id} is an object`);
    if (!s.on || typeof s.on !== "object" || Array.isArray(s.on) || Object.values(s.on).some((t) => typeof t !== "string"))
      throw new FlowError(`step ${id}'s exits are an object of state to step: "on": {"done": "next", "cancelled": "end:dropped"}`);
    if (s.ticket && (typeof s.ticket !== "object" || typeof s.ticket.title !== "string"))
      throw new FlowError(`step ${id}'s ticket is an object with a title: "ticket": {"title": "…", "role": "…"}`);
    if (s.parallel && (typeof s.parallel !== "object" || Array.isArray(s.parallel)))
      throw new FlowError(
        `step ${id}'s parallel is an object of branches: "parallel": {"docs": {"flow": "docs-update"}, "tests": {"ticket": {…}}}`,
      );
    if (s.ask && (typeof s.ask !== "object" || !Array.isArray(s.ask.options)))
      throw new FlowError(
        `step ${id}'s ask has a question and options: "ask": {"question": "…", "options": [{"state": "yes", "choice": "Ship it"}]}`,
      );
    if (s.results && (!Array.isArray(s.results) || s.results.some((r) => typeof r !== "string")))
      throw new FlowError(`step ${id}'s results are a list of names: "results": ["bug", "feature"]`);
  }
  if (b.triggers !== undefined && !Array.isArray(b.triggers))
    throw new FlowError(
      'a flow\'s triggers are a list: "triggers": [{"event": "created", "where": {"labels": "report"}, "title": "{event.title}"}]',
    );
  const out: FlowBody = {
    title: String(b.title ?? ""),
    about: String(b.about ?? ""),
    start: b.start,
    steps: b.steps,
    ...(b.maxSteps !== undefined ? { maxSteps: b.maxSteps } : {}),
    ...(b.inputs !== undefined ? { inputs: b.inputs } : {}),
    ...(b.triggers !== undefined ? { triggers: b.triggers } : {}),
  };
  const first = [...Value.Errors(FlowBody, out)][0];
  if (first) throw new FlowError(`not a flow at ${first.instancePath || "/"}: ${first.message}`);
  return out;
}
