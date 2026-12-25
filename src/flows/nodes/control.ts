// The node types that shape a run rather than do work: a choice by expressions (core/switch), a wait for a time or an
// event (core/wait), a signal for other workflows (core/emit), scopes (core/group, core/loop) and another workflow run
// as one node (core/workflow).

import { Type } from "typebox";
import { type Actor, event } from "../../data/db.ts";
import { at, evaluate, truthy } from "../../lib/expr.ts";
import { type Doc, type Node, walk } from "../../lib/workflow-doc.ts";
import { durationMs } from "../../nodes/check.ts";
import { eventType } from "../../nodes/events.ts";
import { type ExecCtx, NODE_API, type NodeType, type OutcomeSpec } from "../../nodes/types.ts";
import * as execs from "../data/wf-execs.ts";
import * as runs from "../data/wf-runs.ts";
import { arrivedAfter, cursorFrom, eventProblems, keyOf } from "../events.ts";
import { parentRun, startRun, stopUnder } from "../run.ts";

const OUTCOME = { pattern: "^[a-z][a-z0-9-]*$" };

type Case = { outcome: string; when: string };

export const switchNode: NodeType = {
  id: "core/switch",
  version: 1,
  api: NODE_API,
  kind: "control",
  title: "Switch",
  summary: "Ends by the first case whose expression holds, or by `otherwise`: a choice made by code, not a model.",
  category: "control",
  keywords: ["if", "branch", "condition", "route", "choose"],
  use: "Choosing a path from values already known: a severity, a count, a label.",
  avoid: "A choice that needs judgment: give an agent node declared results instead.",
  examples: [
    {
      about: "send urgent bugs one way and the rest another",
      node: {
        type: "core/switch@1",
        params: { cases: [{ outcome: "urgent", when: "triage.severity in ['high', 'critical']" }] },
        after: ["triage.bug"],
      },
    },
  ],
  params: Type.Object(
    {
      cases: Type.Array(
        Type.Object({ outcome: Type.String(OUTCOME), when: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
        {
          minItems: 1,
        },
      ),
      otherwise: Type.Optional(Type.String({ ...OUTCOME, description: "the outcome when no case holds (default otherwise)" })),
    },
    { additionalProperties: false },
  ),
  exprs: (n) => ((n.params?.cases as Case[] | undefined) ?? []).map((c, i) => ({ path: `cases.${i}.when`, expr: c.when })),
  outcomes: (n) => {
    const cases = (n.params?.cases as Case[] | undefined) ?? [];
    const names = [...new Set(cases.map((c) => c.outcome))];
    return [
      ...names.map((o) => ({ name: o, about: `a case for ${o} held` })),
      { name: String(n.params?.otherwise ?? "otherwise"), about: "no case held" },
    ];
  },
  effects: ["pure"],
  idempotent: true,
  start(x) {
    for (const c of x.params.cases as Case[]) if (truthy(evaluate(c.when, x.lookup, { now: x.now }))) return { outcome: c.outcome };
    return { outcome: String(x.params.otherwise ?? "otherwise") };
  },
};

type WaitP = { for?: string; event?: string; where?: string };

export const waitNode: NodeType = {
  id: "core/wait",
  version: 1,
  api: NODE_API,
  kind: "wait",
  title: "Wait",
  summary:
    "Waits for a time to pass (`for`), or for an event (`event`, narrowed by `where`): a typed event (`radar.flow.signal`) or a kind in Radar's log. An event that came after the run started still counts, so one that arrives before the wait is reached isn't lost; each event wakes one wait of a run.",
  category: "control",
  keywords: ["delay", "sleep", "until", "event", "signal", "reply", "correlate"],
  use: "Giving something time (a deploy to settle), waiting for a customer's reply (`where` naming the run's own conversation), or another workflow's signal (core/emit).",
  avoid: "Waiting on work a node of this run started: nodes wait on their own work already.",
  examples: [
    { about: "an hour's pause", node: { type: "core/wait@1", params: { for: "1h" }, after: ["deploy.done"] } },
    {
      about: "until another workflow signals the release is out",
      node: {
        type: "core/wait@1",
        params: { event: "radar.flow.signal", where: "event.data.signal == 'released'" },
        after: ["merge.done"],
        policy: { timeout: "2d" },
      },
    },
  ],
  params: Type.Object(
    {
      for: Type.Optional(Type.String({ description: "how long: 30m, 6h, 2d" })),
      event: Type.Optional(
        Type.String({ description: "an event type (radar.flow.signal; radar flow events lists them), or a kind in Radar's log" }),
      ),
      where: Type.Optional(Type.String({ description: "an expression the event must meet, over event.<field> and the run's own values" })),
    },
    { additionalProperties: false },
  ),
  exprs: (n) => (typeof n.params?.where === "string" ? [{ path: "where", expr: n.params.where as string }] : []),
  roots: ["event"],
  outputs: (n) => [
    {
      name: "event",
      type: "json",
      about: "the event it waited for (an event wait)",
      ...(eventType(String(n.params?.event ?? ""))?.sensitive ? { sensitive: true } : {}),
    },
  ],
  outcomes: (n) => (n.params?.event ? [{ name: "arrived", about: "the event came" }] : [{ name: "done", about: "the time passed" }]),
  effects: ["reads"],
  timeout: "7d",
  validate(n) {
    const p = (n.params ?? {}) as WaitP;
    if (!p.for === !p.event)
      return [{ path: "params", code: "wait", message: "a wait is for a time (for) or an event (event), one of them", level: "error" }];
    if (p.for && durationMs(p.for) === null)
      return [{ path: "params.for", code: "duration", message: `${p.for} isn't a duration: 30m, 6h, 2d`, level: "error" }];
    if (p.where && !p.event) return [{ path: "params.where", code: "where", message: "where narrows an event wait", level: "error" }];
    return eventProblems(n, ["where"]);
  },
  start(x) {
    const p = x.params as WaitP;
    if (p.for) return { job: { until: x.now + (durationMs(p.for) ?? 0) } };
    return { job: { seq: cursorFrom(x.db, String(p.event), x.run.started) } };
  },
  poll(x, job) {
    const p = x.params as WaitP;
    if (p.for) return x.now >= Number(job.until) ? { outcome: "done" } : null;
    const taken = new Set(
      execs
        .ofRun(x.db, x.run.id)
        .filter((e) => e.outcome === "arrived")
        .map((e) => keyOf(e.outputs.event)),
    );
    let seq = Number(job.seq);
    for (const a of arrivedAfter(x.db, String(p.event), seq)) {
      seq = a.at;
      if (taken.has(a.key)) continue;
      const lookup = (path: string[]) => (path[0] === "event" ? at(a.event, path.slice(1)) : x.lookup(path));
      if (!p.where || truthy(evaluate(p.where, lookup, { now: x.now }))) return { outcome: "arrived", outputs: { event: a.event } };
    }
    return seq === Number(job.seq) ? null : { job: { ...job, seq } };
  },
};

export const emitNode: NodeType = {
  id: "core/emit",
  version: 1,
  api: NODE_API,
  kind: "action",
  title: "Emit a signal",
  summary:
    "Records a signal with a name and the node's inputs (the event radar.flow.signal), for another workflow to start on (core/event) or wake on (core/wait).",
  category: "control",
  keywords: ["signal", "event", "notify", "publish"],
  use: "Telling other workflows something happened: a release went out, a customer was answered.",
  examples: [
    {
      about: "signal that a release is out",
      node: { type: "core/emit@1", params: { signal: "released" }, inputs: { version: { from: "tag.version" } }, after: ["tag.done"] },
    },
  ],
  params: Type.Object({ signal: Type.String({ pattern: "^[a-z][a-z0-9-]*$" }) }, { additionalProperties: false }),
  inputs: (n) => Object.keys(n.inputs ?? {}).map((name) => ({ name, type: "any", about: "a value the signal carries" })),
  outcomes: [{ name: "done", about: "it was recorded" }],
  effects: ["writes"],
  start(x) {
    event(x.db, x.actor, "flow_signal", null, { signal: x.params.signal, flow: x.run.workflow, run: x.run.id, data: x.inputs });
    return { outcome: "done" };
  },
};

/** A scope's outcomes: its exits, and for a loop `limit` (it ran `max` rounds and was told to go again). */
const scopeOutcomes =
  (loop: boolean) =>
  (n: Node): OutcomeSpec[] => [
    ...Object.keys(n.exits ?? {})
      .filter((e) => !(loop && e === "again"))
      .map((e) => ({ name: e, about: `its graph left by ${e}` })),
    ...(loop ? [{ name: "limit", about: "it ran its most rounds and would go again" }] : []),
  ];

export const groupNode: NodeType = {
  id: "core/group",
  version: 1,
  api: NODE_API,
  kind: "scope",
  title: "Group",
  summary: "A graph of its own inside one node: it ends by its `exits`, and anything still running inside is cancelled then.",
  category: "scopes",
  keywords: ["scope", "subgraph", "region", "cancel", "parallel"],
  use: "Branches that run side by side and end together (the first to reach an exit wins), or a part with one timeout.",
  examples: [
    {
      about: "docs and tests written side by side; done when both are",
      node: {
        type: "core/group@1",
        nodes: {
          docs: { type: "core/agent@1", params: { title: "Docs for {run.title}", stage: "build" } },
          tests: { type: "core/agent@1", params: { title: "Tests for {run.title}", stage: "build" } },
          both: {
            type: "core/switch@1",
            params: { cases: [{ outcome: "yes", when: "true" }] },
            after: ["docs.done", "tests.done"],
            join: "all",
          },
        },
        exits: { done: ["both.yes"] },
        after: ["build.done"],
      },
    },
  ],
  params: Type.Object({}, { additionalProperties: false }),
  outputs: [
    { name: "rounds", type: "number", about: "1" },
    { name: "winner", type: "text", about: "the node whose outcome reached the exit" },
  ],
  outcomes: scopeOutcomes(false),
  effects: ["pure"],
  scope: "group",
};

/** A scope's nodes that start when it does: those with nothing in `after`. */
const branches = (n: Node) => Object.entries(n.nodes ?? {}).filter(([, x]) => !(x as Node).after?.length);

export const raceNode: NodeType = {
  id: "core/race",
  version: 1,
  api: NODE_API,
  kind: "scope",
  title: "Race",
  summary:
    "Branches started together: the first to reach an exit ends it, the rest are cancelled, and `winner` names the node that got there.",
  category: "scopes",
  keywords: ["first", "fastest", "either", "whichever", "timeout", "parallel"],
  use: "Whichever comes first: a reply or a deadline, the cheap model or the strong one, two ways to find the same answer.",
  avoid: "Branches that should all finish: use core/group with a join.",
  examples: [
    {
      about: "a customer's reply, or a day without one",
      node: {
        type: "core/race@1",
        nodes: {
          reply: {
            type: "core/wait@1",
            params: { event: "service.inbound", where: "event.data.key == input.conversation" },
            policy: { timeout: "2d" },
          },
          day: { type: "core/wait@1", params: { for: "1d" } },
        },
        exits: { replied: ["reply.arrived"], quiet: ["day.elapsed", "reply.timed-out"] },
        after: ["send.done"],
      },
    },
  ],
  params: Type.Object({}, { additionalProperties: false }),
  outputs: [{ name: "winner", type: "text", about: "the node whose outcome reached the exit" }],
  outcomes: scopeOutcomes(false),
  effects: ["pure"],
  scope: "group",
  validate: (n) =>
    branches(n).length >= 2
      ? []
      : [
          {
            path: "nodes",
            code: "race",
            message: "a race needs two or more branches: nodes inside it with nothing in after",
            level: "error" as const,
            fix: "one branch is a core/group",
          },
        ],
};

const MAP_EXITS = ["done", "failed"];

export const mapNode: NodeType = {
  id: "core/map",
  version: 1,
  api: NODE_API,
  kind: "scope",
  title: "Map",
  summary:
    "A graph run once for each item of a list, `concurrency` at a time: `item` is its item and `map.index` its place, from 1. Each item ends by its graph's exit `done` or `failed`; the map ends done when every item has, or failed once more than `failures` items failed.",
  category: "scopes",
  keywords: ["each", "for each", "list", "batch", "fan out", "parallel", "items"],
  use: "The same work for each of several things: each failing check, each customer on a list, each file changed.",
  avoid: "A fixed handful of different branches: use core/group.",
  examples: [
    {
      about: "a fix for each failing check, two at a time; one may fail",
      node: {
        type: "core/map@1",
        params: { concurrency: 2, failures: 1 },
        inputs: { items: { from: "checks.failing" } },
        nodes: { fix: { type: "core/agent@1", params: { title: "Fix {item}: {run.title}", stage: "build" } } },
        exits: { done: ["fix.done"], failed: ["fix.cancelled", "fix.timed-out"] },
        after: ["checks.failed"],
      },
    },
  ],
  params: Type.Object(
    {
      concurrency: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "items run at once (default 4)" })),
      failures: Type.Optional(Type.Integer({ minimum: 0, description: "items that may end failed before the map does (default 0)" })),
    },
    { additionalProperties: false },
  ),
  inputs: [{ name: "items", type: "any", about: "the list it runs over", required: true }],
  outputs: [
    {
      name: "results",
      type: "list<json>",
      about:
        "one flat object an item: `index` (its place, from 1), `exit`, and beside them each output of the node that ended it, by name ({index, exit, summary}, not {index, exit, outputs: {summary}})",
    },
    { name: "failed", type: "number", about: "how many items ended failed" },
  ],
  outcomes: [
    { name: "done", about: "every item ended, and no more than `failures` failed" },
    { name: "failed", about: "more than `failures` items failed: the rest were cancelled", error: true },
  ],
  effects: ["pure"],
  scope: "map",
  validate: (n) => [
    ...Object.keys(n.exits ?? {})
      .filter((x) => !MAP_EXITS.includes(x))
      .map((x) => ({
        path: `exits.${x}`,
        code: "map-exit",
        message: `an item ends by done or failed, not ${x}`,
        level: "error" as const,
        fix: "name the item's ends done and failed; route on the map's results after it",
      })),
    ...(n.exits?.done
      ? []
      : [
          {
            path: "exits",
            code: "map-exit",
            message: "a map's graph needs a done exit",
            level: "error" as const,
            fix: '"exits": {"done": ["<node>.done"]}',
          },
        ]),
  ],
};

export const loopNode: NodeType = {
  id: "core/loop",
  version: 1,
  api: NODE_API,
  kind: "scope",
  title: "Loop",
  summary: "A graph run again each time it reaches its `again` exit, at most `max` rounds; then it ends by `limit`.",
  category: "scopes",
  keywords: ["repeat", "retry", "rounds", "iterate", "until"],
  use: "Work that repeats until it's right: fix and check again, a review round after each change. `loop.iteration` is the round, from 1.",
  avoid: "Running one node again when it fails: give it a `policy.retry`.",
  examples: [
    {
      about: "fix until the checks pass, at most three rounds",
      node: {
        type: "core/loop@1",
        params: { max: 3 },
        nodes: {
          fix: { type: "core/agent@1", params: { title: "Fix the checks (round {loop.iteration})", stage: "build" } },
          checks: { type: "core/script@1", params: { role: "checker", commands: ["pnpm check"] }, after: ["fix.done"] },
        },
        exits: { passed: ["checks.done"], again: ["checks.failed"] },
        after: ["build.done"],
      },
    },
  ],
  params: Type.Object({ max: Type.Integer({ minimum: 1, maximum: 20, description: "the most rounds" }) }, { additionalProperties: false }),
  outputs: [{ name: "rounds", type: "number", about: "how many rounds it ran" }],
  outcomes: scopeOutcomes(true),
  effects: ["pure"],
  scope: "loop",
};

/** How deep workflows may run workflows. */
export const MAX_DEPTH = 10;

/** The chain of workflows by which `d` (the last of `chain`) runs `name` again, through their live versions, or null. */
function runsBack(name: string, chain: string[], d: Doc, live: (name: string) => Doc | null): string[] | null {
  if (chain.length > MAX_DEPTH + 1) return null;
  for (const { node } of walk(d.nodes)) {
    const next = node.type.startsWith("core/workflow@") ? String(node.params?.workflow ?? "") : "";
    if (!next || chain.slice(1).includes(next)) continue;
    if (next === name) return [...chain, name];
    const nd = live(next);
    const found = nd ? runsBack(name, [...chain, next], nd, live) : null;
    if (found) return found;
  }
  return null;
}

type WfP = { workflow: string; version?: number; title?: string };

export const workflowNode: NodeType = {
  id: "core/workflow",
  version: 1,
  api: NODE_API,
  kind: "sub-workflow",
  title: "Workflow",
  summary: "Runs another workflow as one node: its inputs are that workflow's inputs, and it ends by the end that run reaches.",
  category: "control",
  keywords: ["subflow", "sub-workflow", "call", "reuse", "compose"],
  use: "Reusing a workflow another one already is: a review loop, a release.",
  examples: [
    {
      about: "run the release workflow with the version tagged",
      node: { type: "core/workflow@1", params: { workflow: "release" }, inputs: { version: { from: "tag.version" } }, after: ["tag.done"] },
    },
  ],
  params: Type.Object(
    {
      workflow: Type.String({ pattern: "^[a-z][a-z0-9-]*$" }),
      version: Type.Optional(Type.Integer({ minimum: 1, description: "a version; without one, its live version when this node starts" })),
      title: Type.Optional(Type.String({ description: "its run's title (a template); without one, this run's" })),
    },
    { additionalProperties: false },
  ),
  templates: ["title"],
  inputs: (n) => Object.keys(n.inputs ?? {}).map((name) => ({ name, type: "any", about: "one of its workflow's inputs" })),
  outputs: [{ name: "run", type: "text", about: "its run's id" }],
  outcomes: (n, c) => {
    const d = c.workflow?.(String(n.params?.workflow ?? ""));
    return [
      ...Object.keys(d?.ends ?? {}).map((e) => ({ name: e, about: `its run ended at ${e}` })),
      { name: "stuck", about: "its run got stuck", error: true },
      { name: "stopped", about: "its run was stopped", error: true },
    ];
  },
  effects: ["writes", "spends"],
  validate(n, c) {
    const p = (n.params ?? {}) as Partial<WfP>;
    if (!p.workflow) return [];
    if (c.name && p.workflow === c.name)
      return [{ path: "params.workflow", code: "self", message: "a workflow can't run itself", level: "error" }];
    const d = c.workflow?.(p.workflow);
    if (!d)
      return c.workflow
        ? [
            {
              path: "params.workflow",
              code: "workflow",
              message: `there's no workflow ${p.workflow}`,
              level: "error",
              fix: "the workflows there are: radar flow",
            },
          ]
        : [];
    const loop = c.name && c.workflow ? runsBack(c.name, [c.name, p.workflow], d, c.workflow) : null;
    if (loop) return [{ path: "params.workflow", code: "self", message: `it would run itself: ${loop.join(" → ")}`, level: "error" }];
    const out: { path: string; code: string; message: string; level: "error" }[] = [];
    for (const k of Object.keys(n.inputs ?? {}))
      if (!d.inputs?.[k])
        out.push({
          path: `inputs.${k}`,
          code: "no-input",
          message: `${p.workflow} has no input ${k} (its inputs: ${Object.keys(d.inputs ?? {}).join(", ") || "none"})`,
          level: "error",
        });
    for (const [k, v] of Object.entries(d.inputs ?? {}))
      if (v.default === undefined && !n.inputs?.[k])
        out.push({ path: "inputs", code: "input-needed", message: `${p.workflow} needs input ${k}`, level: "error" });
    return out;
  },
  start(x) {
    const p = x.params as WfP;
    let depth = 0;
    for (let up = runs.get(x.db, x.run.id) ?? null; up; up = parentRun(x.db, up)) depth++;
    if (depth >= MAX_DEPTH) throw new Error(`it would run ${p.workflow} more than ${MAX_DEPTH} workflows deep`);
    const child = startRun({ db: x.db, home: x.home, ...(x.wc ? { wc: x.wc } : {}) }, x.actor, p.workflow, {
      title: p.title?.trim() || x.run.title,
      brief: [x.run.brief.trim(), x.handedOn.trim() !== x.run.brief.trim() ? x.handedOn.trim() : ""].filter(Boolean).join("\n\n"),
      repo: x.run.repo,
      stream: x.run.stream,
      input: x.inputs,
      ...(p.version !== undefined ? { version: p.version } : {}),
      parent: x.node.exec,
    });
    return { job: { run: child.id } };
  },
  poll(x, job) {
    const child = runs.get(x.db, String(job.run));
    if (!child) return { outcome: "stopped", error: "its run is gone" };
    if (child.status === "running") return null;
    const handoff = execs
      .ofRun(x.db, child.id)
      .filter((r) => r.handoff)
      .at(-1)?.handoff;
    const base = { outputs: { run: child.id }, ...(handoff ? { handoff } : {}) };
    if (child.status === "ended") return { outcome: String(child.ended_by), ...base };
    return { outcome: child.status, error: `${child.workflow} (${child.id}) is ${child.status}: ${child.why ?? ""}`, ...base };
  },
  cancel(x: ExecCtx, job, why) {
    const child = runs.get(x.db, String(job.run));
    if (child && (child.status === "running" || child.status === "stuck"))
      stopUnder(
        { db: x.db, home: x.home, ...(x.wc ? { wc: x.wc } : {}) },
        x.actor as Actor,
        child,
        `${x.run.workflow}'s node ${x.node.id} moved on: ${why}`,
      );
  },
};
