// The node types that start runs: by hand (core/start), on a schedule (core/schedule) and on an event (core/event): a
// typed event from the inbox (src/flows/events.ts), or a kind in Radar's log. A trigger sits at the top of a workflow
// with nothing before it; its outputs are what it hands the run. Every trigger that fires by itself takes `max`, its most runs a day (src/flows/triggers.ts holds it to that).

import { Type } from "typebox";
import { at, evaluate, renderTemplate, truthy } from "../../lib/expr.ts";
import { nextDue, scheduleProblem } from "../../lib/schedule.ts";
import { local } from "../../lib/time.ts";
import { eventType } from "../../nodes/events.ts";
import { NODE_API, type NodeType } from "../../nodes/types.ts";
import * as execs from "../data/wf-execs.ts";
import { arrivedAfter, cursorNow, eventProblems } from "../events.ts";
import { webhookType } from "../webhooks.ts";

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
    "Starts a run for each new event of a type that meets `where`: a typed event (`radar.ticket.created`, `service.inbound`; radar flow events lists them) or a kind in Radar's log. Events of tickets a workflow filed never start one, so a workflow's own work can't loop.",
  category: "triggers",
  keywords: ["event", "webhook", "when", "on", "listen", "message", "conversation"],
  use: "Reacting to what happens: a ticket labelled `report` filed, a PR closed, a customer's message, another workflow's signal.",
  examples: [
    {
      about: "each new ticket labelled report",
      node: {
        type: "core/event@1",
        params: { event: "radar.ticket.created", where: "'report' in event.data.labels", title: "Report: {event.data.title}" },
      },
    },
    {
      about: "each customer's new message in Intercom",
      node: {
        type: "core/event@1",
        params: { event: "service.inbound", where: "event.data.service == 'intercom'", title: "Customer: {event.data.where}" },
      },
    },
  ],
  params: Type.Object(
    {
      event: Type.String({
        minLength: 1,
        description: "an event type (radar.ticket.created; radar flow events lists them), or a kind in Radar's log (created)",
      }),
      where: Type.Optional(Type.String({ description: "an expression the event must meet, over event.<field>" })),
      title: TITLE,
      max: MAX,
    },
    { additionalProperties: false },
  ),
  templates: ["title"],
  roots: ["event"],
  exprs: (n) => (typeof n.params?.where === "string" ? [{ path: "where", expr: n.params.where as string }] : []),
  outputs: (n) => [
    {
      name: "event",
      type: "json",
      about: "the event: a typed one's id, source, type, subject, time and data; a log kind's payload, kind, actor and ticket",
      ...(eventType(String(n.params?.event ?? ""))?.sensitive ? { sensitive: true } : {}),
    },
  ],
  outcomes: FIRED,
  effects: ["reads"],
  validate: (n) => eventProblems(n, ["where", "title"]),
  trigger: {
    fire(c) {
      const p = c.params as EventP;
      if (c.state.seq === undefined) return { runs: [], state: { seq: cursorNow(c.db, p.event) } };
      let seq = Number(c.state.seq);
      const runs: { outputs: Record<string, unknown>; title: string; why: string }[] = [];
      for (const a of arrivedAfter(c.db, p.event, seq)) {
        seq = a.at;
        if (a.ticket && execs.byTicket(c.db, a.ticket)) continue;
        const lookup = (path: string[]) =>
          path[0] === "event" ? at(a.event, path.slice(1)) : path[0] === "now" ? local(c.now, "date") : undefined;
        if (p.where && !truthy(evaluate(p.where, lookup, { now: c.now }))) continue;
        const title = renderTemplate(p.title, lookup);
        if (title.missing.length) continue;
        runs.push({ outputs: { event: a.event }, title: title.text, why: `${p.event} ${a.key}` });
      }
      return { runs, state: { ...c.state, seq } };
    },
  },
};

type WebhookP = { where?: string; title: string; max?: number; sensitive?: boolean };

export const webhookNode: NodeType = {
  id: "core/webhook",
  version: 1,
  api: NODE_API,
  kind: "trigger",
  title: "On a webhook",
  summary:
    "Starts a run for each delivery to the workflow's own URL, signed with its secret (HMAC-SHA256 of the body, as GitHub and Gitea sign). The person sets the secret and gets the URL with `radar flow webhook <workflow> <node>`. A CloudEvents envelope gives the event its id, type, subject and time; any other body is its `data`. The same delivery twice (by its id) starts one run.",
  category: "triggers",
  keywords: ["webhook", "http", "post", "url", "cloudevents", "outside", "incoming", "callback"],
  use: "Starting a run from a system outside Radar that can send a signed webhook: a form, a monitoring alert, a deploy, a CI system.",
  avoid: "Events Radar already records (radar flow events lists them): use core/event. A git host's webhooks are `forge.hook` events.",
  examples: [
    {
      about: "each alert a monitoring system sends",
      node: {
        type: "core/webhook@1",
        params: { where: "event.data.status == 'firing'", title: "Alert: {event.data.alertname}" },
      },
    },
  ],
  params: Type.Object(
    {
      where: Type.Optional(Type.String({ description: "an expression the delivery must meet, over event.<field>" })),
      title: TITLE,
      max: MAX,
      sensitive: Type.Optional(
        Type.Boolean({ description: "what it carries is someone else's, forgotten after the workflow's retention (default true)" }),
      ),
    },
    { additionalProperties: false },
  ),
  templates: ["title"],
  roots: ["event"],
  exprs: (n) => (typeof n.params?.where === "string" ? [{ path: "where", expr: n.params.where as string }] : []),
  outputs: (n) => [
    {
      name: "event",
      type: "json",
      about: "the delivery: its id, source, type, subject, time and data (the body, or a CloudEvent's data)",
      ...(n.params?.sensitive !== false ? { sensitive: true } : {}),
    },
  ],
  outcomes: FIRED,
  effects: ["reads"],
  trigger: {
    fire(c) {
      const p = c.params as WebhookP;
      const type = webhookType(c.workflow, c.node);
      if (c.state.seq === undefined) return { runs: [], state: { seq: cursorNow(c.db, type) } };
      let seq = Number(c.state.seq);
      const runs: { outputs: Record<string, unknown>; title: string; why: string }[] = [];
      for (const a of arrivedAfter(c.db, type, seq)) {
        seq = a.at;
        const lookup = (path: string[]) =>
          path[0] === "event" ? at(a.event, path.slice(1)) : path[0] === "now" ? local(c.now, "date") : undefined;
        if (p.where && !truthy(evaluate(p.where, lookup, { now: c.now }))) continue;
        const title = renderTemplate(p.title, lookup);
        if (title.missing.length) continue;
        runs.push({ outputs: { event: a.event }, title: title.text, why: `webhook ${a.key}` });
      }
      return { runs, state: { ...c.state, seq } };
    },
  },
};
