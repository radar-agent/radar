// The node types that start runs: by hand (core/start), on a schedule (core/schedule) and on an event in Radar's log
// (core/event). A trigger sits at the top of a workflow with nothing before it; its outputs are what it hands the run.
// Every trigger that fires by itself takes `max`, its most runs a day (src/flows/triggers.ts holds it to that).

import { Type } from "typebox";
import { at, evaluate, renderTemplate, truthy } from "../../lib/expr.ts";
import { nextDue, scheduleProblem } from "../../lib/schedule.ts";
import { local } from "../../lib/time.ts";
import { NODE_API, type NodeType } from "../../nodes/types.ts";
import * as execs from "../data/wf-execs.ts";
import * as triggerData from "../data/wf-triggers.ts";
import { eventFields } from "../events.ts";

const MAX = Type.Optional(Type.Integer({ minimum: 1, maximum: 200, description: "its most runs a day (default 10)" }));
const TITLE = Type.String({ minLength: 1, description: "each run's title (a template)" });
const FIRED = [{ name: "fired", about: "it started this run" }];

export const startNode: NodeType = {
  id: "core/start",
  version: 1,
  api: NODE_API,
  kind: "trigger",
  title: "Start by hand",
  summary:
    "Starts a run when someone starts it: `radar flow start`, the Flow page, or another workflow's core/workflow node. The run's values are `input.<name>`.",
  category: "triggers",
  keywords: ["manual", "start", "begin", "entry"],
  use: "Every workflow that's started by hand or run by another workflow.",
  examples: [{ about: "the usual first node", node: { type: "core/start@1" } }],
  params: Type.Object({}, { additionalProperties: false }),
  outcomes: FIRED,
  effects: ["pure"],
  trigger: { manual: true },
};

type SchedP = { every?: string; at?: string; cron?: string; title: string; max?: number };

export const scheduleNode: NodeType = {
  id: "core/schedule",
  version: 1,
  api: NODE_API,
  kind: "trigger",
  title: "Schedule",
  summary:
    "Starts a run on a schedule: `every` (6h, day, friday), `at` (09:30) or `cron`. A schedule missed while Radar was off fires once; one whose last run is still going waits.",
  category: "triggers",
  keywords: ["cron", "daily", "weekly", "timer", "every"],
  use: "Work that recurs: a weekly report, a nightly check.",
  examples: [
    { about: "every Monday at nine", node: { type: "core/schedule@1", params: { cron: "0 9 * * 1", title: "Weekly report, {now}" } } },
  ],
  params: Type.Object(
    { every: Type.Optional(Type.String()), at: Type.Optional(Type.String()), cron: Type.Optional(Type.String()), title: TITLE, max: MAX },
    { additionalProperties: false },
  ),
  templates: ["title"],
  outputs: [{ name: "at", type: "number", about: "when it fell due (milliseconds)" }],
  outcomes: FIRED,
  effects: ["pure"],
  trigger: {
    single: true,
    fire(c) {
      const p = c.params as SchedP;
      const first = Number(c.state.first_seen ?? 0);
      if (!first) return { runs: [], state: { first_seen: c.now } };
      const anchor = Number(c.state.last_due ?? first);
      const due = nextDue(p, anchor, anchor);
      if (due === null || due > c.now) return { runs: [], state: c.state };
      const title = renderTemplate(p.title, (path) => (path[0] === "now" ? local(c.now, "date") : undefined)).text;
      return { runs: [{ outputs: { at: c.now }, title, why: "it fell due" }], state: { ...c.state, last_due: c.now } };
    },
  },
  validate(n) {
    const p = (n.params ?? {}) as Partial<SchedP>;
    if (!p.every && !p.at && !p.cron)
      return [{ path: "params", code: "schedule", message: "a schedule needs every, at or cron", level: "error" }];
    const bad = scheduleProblem(p);
    return bad ? [{ path: "params", code: "schedule", message: bad, level: "error" }] : [];
  },
};

type EventP = { event: string; where?: string; title: string; max?: number };

export const eventNode: NodeType = {
  id: "core/event",
  version: 1,
  api: NODE_API,
  kind: "trigger",
  title: "On an event",
  summary:
    "Starts a run for each new event of a kind in Radar's log that meets `where`. Events of tickets a workflow filed never start one, so a workflow's own work can't loop.",
  category: "triggers",
  keywords: ["event", "webhook", "when", "on", "listen"],
  use: "Reacting to what happens: a ticket labelled `report` filed, a PR closed, another workflow's signal (`flow_signal`).",
  examples: [
    {
      about: "each new ticket labelled report",
      node: { type: "core/event@1", params: { event: "created", where: "'report' in event.labels", title: "Report: {event.title}" } },
    },
  ],
  params: Type.Object(
    {
      event: Type.String({ minLength: 1, description: "the event's kind: created, status, pr_closed, flow_signal, …" }),
      where: Type.Optional(Type.String({ description: "an expression the event must meet, over event.<field>" })),
      title: TITLE,
      max: MAX,
    },
    { additionalProperties: false },
  ),
  templates: ["title"],
  roots: ["event"],
  exprs: (n) => (typeof n.params?.where === "string" ? [{ path: "where", expr: n.params.where as string }] : []),
  outputs: [
    { name: "event", type: "json", about: "the event: its payload, kind, actor, ticket, and a ticket's labels, repo, title and status" },
  ],
  outcomes: FIRED,
  effects: ["reads"],
  trigger: {
    fire(c) {
      const p = c.params as EventP;
      if (c.state.seq === undefined) return { runs: [], state: { seq: triggerData.lastSeq(c.db) } };
      let seq = Number(c.state.seq);
      const runs: { outputs: Record<string, unknown>; title: string; why: string }[] = [];
      for (const e of triggerData.eventsAfter(c.db, p.event, seq)) {
        seq = e.seq;
        if (e.ticket && execs.byTicket(c.db, e.ticket)) continue;
        const fields = eventFields(c.db, e);
        const lookup = (path: string[]) =>
          path[0] === "event" ? at(fields, path.slice(1)) : path[0] === "now" ? local(c.now, "date") : undefined;
        if (p.where && !truthy(evaluate(p.where, lookup, { now: c.now }))) continue;
        const title = renderTemplate(p.title, lookup);
        if (title.missing.length) continue;
        runs.push({ outputs: { event: fields }, title: title.text, why: `${e.kind} #${e.seq}` });
      }
      return { runs, state: { ...c.state, seq } };
    },
  },
};
