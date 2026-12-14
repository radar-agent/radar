// The fleet (/api/fleet, the Fleet page and each stream's team view): who's working, what they've said to each other,
// and what Radar handed to whom, over a window of time. Read-only, from the event log, the workers table, the usage
// ledger and the live context rows; nothing here is inferred that the records don't say.
//
// Lanes: "you", "radar" (the lead and Radar's own code: the conductor, the review gate), then one per worker
// (`worker-<ticket>`, as its events are signed).
//
// A delegation's arrow runs from a filing or queueing event by Radar or the person to the first claim of that ticket
// after it; a claim with no such event in the window has no arrow.

import { type Peek, peek } from "../conductor/tell.ts";
import type { Db } from "../data/db.ts";
import {
  askForWhom,
  eventsInWindow,
  type FleetTicket,
  lastContextByTicket,
  leadLastAt,
  leadLastRequest,
  ledgerByTicket,
  openAskCounts,
  personAskCount,
  runLastContext,
  runLastStep,
  runsInWindow,
  ticketPr,
  ticketsByIds,
  ticketsWaitingOnPerson,
} from "../data/queries/fleet.ts";
import { modelInfo } from "../harness/registry.ts";
import { parseRoute } from "../harness/routes.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { getMachine, LOCAL } from "../machines/machines.ts";
import { roundsRun } from "../prs/rounds.ts";
import { roleShown } from "../tasks/stage-roles.ts";
import { GENERAL, listStreams, streamOf } from "../tasks/streams.ts";
import { isLead } from "../tasks/tickets.ts";
import { liveRows } from "../usage/live-context.ts";
import { ScopeError, type Tone, toneOf } from "./work.ts";

export const SINCE: Record<string, number> = { "6h": 6 * 3_600_000, "24h": 86_400_000, "3d": 3 * 86_400_000, "7d": 7 * 86_400_000 };

export type EvKind = "filed" | "queued" | "claimed" | "asked" | "answered" | "told" | "handback" | "round" | "gate" | "released";
export type LaneEvent = {
  seq: number;
  at: number;
  lane: string;
  kind: EvKind;
  ticket: string | null;
  text: string;
  actor: string;
  to: string | null;
};
export type Delegation = {
  ticket: string;
  kind: "filed" | "queued";
  from: string;
  fromSeq: number;
  fromAt: number;
  to: string;
  toSeq: number;
  toAt: number;
};
export type Span = {
  lane: string;
  ticket: string;
  epoch: number;
  start: number;
  end: number | null;
  outcome: string | null;
  route: string | null;
};
export type FleetAgent = {
  id: string;
  ticket: string;
  title: string;
  stream: string | null;
  role: string;
  route: string | null;
  machine: string | null;
  tone: Tone;
  status: string;
  running: boolean;
  runs: number;
  started: number | null;
  ms: number;
  /** Tokens sent and written in the window (the ledger's, plus a running run's live count); steps: model requests. */
  tokens: number;
  steps: number;
  /** The last request's context and the model's window; `live`: from the running agent's stream, not the ledger. */
  context: number | null;
  window: number | null;
  contextAt: number | null;
  live: boolean;
  lastAt: number;
};
export type WorkItem = {
  id: string;
  title: string;
  tone: Tone;
  status: string;
  phase: "in_progress" | "pending" | "done";
  stream: string | null;
  role: string;
  /** Whom it waits on now: you (an open ask, or your review), Radar (an ask for the lead), or nobody. */
  waitsOn: "you" | "radar" | null;
  by: string | null;
  at: number | null;
  agent: string | null;
  brief: string;
};
export type Fleet = {
  since: number;
  until: number;
  range: string;
  stream: string | null;
  radar: {
    state: "working" | "idle";
    lastAt: number | null;
    doing: string;
    filed: number;
    queued: number;
    answered: number;
    told: number;
    /** Open asks the person must answer, and tickets waiting on the person's review. */
    waiting: { asks: number; review: number };
    context: { tokens: number; window: number | null; at: number } | null;
  };
  streams: { name: string; title: string; agents: string[] }[];
  agents: FleetAgent[];
  events: LaneEvent[];
  delegations: Delegation[];
  spans: Span[];
  items: WorkItem[];
  tiles: { agents: number; running: number; items: number; messages: number };
  hiddenAgents: number;
  gaps: string[];
};

type TicketRow = FleetTicket;

const KINDS = [
  "created",
  "status",
  "claimed",
  "asked",
  "answered",
  "worker_told",
  "handback_pending",
  "handback",
  "pr_round",
  "gate",
  "released",
];
const LANES_MAX = 60;
const EVENTS_MAX = 2000;

/** Which lane an actor's events go in: the person's, Radar's (the lead and Radar's own code), or a worker's. */
export function laneOf(actor: string): string {
  if (actor.startsWith("agent:worker-")) return actor.slice("agent:".length);
  if (actor.startsWith("human:") && !isLead(actor)) return "you";
  return "radar";
}
const workerLane = (ticket: string) => `worker-${ticket}`;

/** The fleet over the last `range` (6h, 24h, 3d, 7d), for everything or one stream (`general` for General). */
export function fleet(db: Db, o: { stream?: string; range?: string; now?: number } = {}): Fleet {
  const now = o.now ?? nowMs();
  const range = o.range && SINCE[o.range] ? o.range : "24h";
  const since = now - (SINCE[range] as number);
  const streams = listStreams(db);
  if (o.stream && o.stream !== GENERAL && !streams.some((s) => s.name === o.stream))
    throw new ScopeError(`no stream ${o.stream} (radar stream list)`);
  const want = o.stream === undefined ? undefined : o.stream === GENERAL ? null : o.stream;

  // The window's events, then every ticket they or a run touch.
  const raw = eventsInWindow(db, since, now, KINDS);
  const runRows = runsInWindow(db, since, now);
  const ids = new Set<string>([...raw.map((e) => e.ticket).filter((x): x is string => Boolean(x)), ...runRows.map((r) => r.ticket)]);
  const tickets = new Map<string, TicketRow>();
  if (ids.size) {
    const list = [...ids];
    for (let i = 0; i < list.length; i += 500) {
      const part = list.slice(i, i + 500);
      for (const t of ticketsByIds(db, part)) tickets.set(t.id, t);
    }
  }
  const streamCache = new Map<string, string | null>();
  const streamOfId = (id: string) => {
    if (!streamCache.has(id)) {
      const t = tickets.get(id);
      streamCache.set(id, t ? streamOf(db, { ...t, labels: JSON.parse(t.labels) as string[] } as never, streams).stream : null);
    }
    return streamCache.get(id) ?? null;
  };
  // The role a ticket's run ran as, else the one its next run would start as (src/tasks/stage-roles.ts).
  const roleOfRow = (t: TicketRow, ran?: string | null) =>
    ran ?? roleShown(db, { ...t, base: null, labels: JSON.parse(t.labels) as string[] } as never, streams);
  const inScope = (id: string | null) =>
    id !== null && tickets.has(id) && tickets.get(id)?.type !== "epic" && (want === undefined || streamOfId(id) === want);
  const openAsks = new Map(openAskCounts(db).map((r) => [`${r.ticket}:${r.for_whom}`, r.n]));
  const asksOn = (id: string) => (openAsks.get(`${id}:person`) ?? 0) + (openAsks.get(`${id}:lead`) ?? 0);

  // The events, each in its lane. Events of tickets out of scope are left out; Radar's and the person's stay only when
  // they're about a ticket in scope.
  const events: LaneEvent[] = [];
  const s = (p: Record<string, unknown>, k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
  for (const e of raw) {
    if (!inScope(e.ticket)) continue;
    const ticket = e.ticket as string;
    let p: Record<string, unknown> = {};
    try {
      p = JSON.parse(e.payload) as Record<string, unknown>;
    } catch {}
    const title = tickets.get(ticket)?.title ?? "";
    const own = workerLane(ticket);
    const by = laneOf(e.actor);
    const push = (lane: string, kind: EvKind, text: string, to: string | null = null) =>
      events.push({ seq: e.seq, at: e.at, lane, kind, ticket, text, actor: e.actor, to });
    switch (e.kind) {
      case "created":
        push(
          by,
          "filed",
          `filed ${ticket}${s(p, "status") === "backlog" ? " (backlog)" : ""}: ${title}`,
          s(p, "status") === "backlog" ? null : own,
        );
        break;
      case "status":
        if (s(p, "to") === "todo" && by !== own)
          push(by, "queued", `queued ${ticket}${s(p, "from") ? ` (was ${s(p, "from")})` : ""}: ${title}`, own);
        break;
      case "claimed":
        push(own, "claimed", `claimed ${ticket} (run ${p.epoch ?? "?"})`);
        break;
      case "asked": {
        const forWhom = s(p, "for") || askForWhom(db, s(p, "ask"))?.for_whom || "person";
        const lane = by === "radar" || by === "you" ? by : own;
        push(lane, "asked", `asked ${forWhom === "lead" ? "Radar" : "you"}: ${s(p, "question")}`, forWhom === "lead" ? "radar" : "you");
        break;
      }
      case "answered":
        push(by, "answered", `answered${s(p, "answer") ? `: ${s(p, "answer")}` : ""}`, own);
        break;
      case "worker_told":
        push(by, "told", `told ${ticket}: ${s(p, "text")}`, own);
        break;
      case "handback_pending":
        push(own, "handback", `handed back${s(p, "handoff") ? `: ${s(p, "handoff")}` : ""}`, "radar");
        break;
      case "handback":
        push(own, "handback", `pushed ${s(p, "branch") || "its branch"} for review`, "radar");
        break;
      case "pr_round":
        push(own, "round", `PR round ${p.round ?? ""} on ${s(p, "pr")}`);
        break;
      case "gate":
        push(
          own,
          "gate",
          `review gate: ${s(p, "status")}${typeof p.blocking === "number" && p.blocking ? `, ${p.blocking} blocking` : ""}`,
        );
        break;
      case "released":
        push(
          own,
          "released",
          p.parked
            ? `parked${s(p, "error") ? `: ${s(p, "error")}` : ""}`
            : `released to ${s(p, "to")}${s(p, "error") ? `: ${s(p, "error")}` : ""}`,
        );
        break;
    }
  }

  // Delegations: a filing or queueing by Radar or the person, then the first claim of that ticket after it.
  const delegations: Delegation[] = [];
  const pending = new Map<string, LaneEvent>();
  for (const e of events) {
    if (!e.ticket) continue;
    if ((e.kind === "filed" || e.kind === "queued") && (e.lane === "radar" || e.lane === "you") && e.to) pending.set(e.ticket, e);
    else if (e.kind === "claimed") {
      const d = pending.get(e.ticket);
      if (d)
        delegations.push({
          ticket: e.ticket,
          kind: d.kind as "filed" | "queued",
          from: d.lane,
          fromSeq: d.seq,
          fromAt: d.at,
          to: e.lane,
          toSeq: e.seq,
          toAt: e.at,
        });
      pending.delete(e.ticket);
    }
  }

  // The workers: one per ticket that ran in the window, or runs now.
  const live = liveRows(db);
  const spans: Span[] = runRows
    .filter((r) => inScope(r.ticket))
    .map((r) => ({
      lane: workerLane(r.ticket),
      ticket: r.ticket,
      epoch: r.epoch,
      start: r.started_at,
      end: r.ended_at,
      outcome: r.outcome,
      route: r.route,
    }));
  const led = new Map<string, { tokens: number; steps: number }>();
  const lastCtx = new Map<string, { context: number; at: number }>();
  const workerIds = [...new Set(spans.map((x) => x.ticket))];
  for (let i = 0; i < workerIds.length; i += 500) {
    const part = workerIds.slice(i, i + 500);
    for (const r of ledgerByTicket(db, part, since, now)) led.set(r.ticket, { tokens: r.tokens, steps: r.steps ?? 0 });
    for (const r of lastContextByTicket(db, part)) lastCtx.set(r.ticket, { context: r.context, at: r.at });
  }
  const windowOf = (route: string | null) => {
    if (!route) return null;
    try {
      return modelInfo(parseRoute(route)).context ?? null;
    } catch {
      return null;
    }
  };
  // Each ticket's spans, runs and events, in their order, grouped once rather than filtered per agent.
  const groupBy = <T extends { ticket: string | null }>(xs: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of xs) {
      if (x.ticket === null) continue;
      const list = m.get(x.ticket);
      if (list) list.push(x);
      else m.set(x.ticket, [x]);
    }
    return m;
  };
  const spansOf = groupBy(spans);
  const runsOf = groupBy(runRows);
  const eventsOf = groupBy(events);
  const agents: FleetAgent[] = workerIds.map((id) => {
    const t = tickets.get(id) as TicketRow;
    const mine = spansOf.get(id) ?? [];
    const last = mine.at(-1) as Span;
    const run = runsOf.get(id)?.at(-1);
    const running = t.status === "in_progress" && last.end === null;
    const l = running ? live.get(id) : undefined;
    const ledger = led.get(id) ?? { tokens: 0, steps: 0 };
    const ctx = l ? { context: l.context, at: l.at } : lastCtx.get(id);
    const evs = eventsOf.get(id) ?? [];
    const ms = mine.reduce((n, x) => n + Math.max(0, Math.min(x.end ?? now, now) - Math.max(x.start, since)), 0);
    return {
      id: workerLane(id),
      ticket: id,
      title: t.title,
      stream: streamOfId(id),
      role: roleOfRow(t, run?.role),
      route: last.route,
      machine: run?.machine ?? null,
      tone: toneOf(t, asksOn(id)),
      status: t.status,
      running,
      runs: mine.length,
      started: last.start,
      ms,
      // A running run's requests aren't in the ledger until it ends: its live count stands in for them.
      tokens: ledger.tokens + (l?.tokens ?? 0),
      steps: ledger.steps + (l?.requests ?? 0),
      context: ctx?.context ?? null,
      window: windowOf(last.route),
      contextAt: ctx?.at ?? null,
      live: Boolean(l),
      lastAt: Math.max(last.end ?? now, ...evs.map((e) => e.at)),
    };
  });
  // Running first, then what waits on someone, then the most recent; past LANES_MAX the oldest are counted, not drawn.
  const rank = (a: FleetAgent) => (a.running ? 0 : a.tone === "failed" ? 1 : a.tone === "waiting" ? 2 : 3);
  agents.sort((a, b) => rank(a) - rank(b) || b.lastAt - a.lastAt);
  const shown = agents.slice(0, LANES_MAX);
  const lanes = new Set(["radar", "you", ...shown.map((a) => a.id)]);
  const keptEvents = events.filter((e) => lanes.has(e.lane)).slice(-EVENTS_MAX);
  const kept = new Set(keptEvents.map((e) => e.seq));

  // Radar itself: what it did in the window, what waits on the person, and its own context as the ledger last saw it.
  const mineR = keptEvents.filter((e) => e.lane === "radar");
  const leadAt = leadLastAt(db, now);
  const lastR = mineR.at(-1);
  const lead = leadLastRequest(db);
  // What waits on you counts every ticket in scope, not only those the window touched: the count is the inbox's.
  for (const t of ticketsWaitingOnPerson(db)) if (!tickets.has(t.id)) tickets.set(t.id, t);
  const scopeIds = [...tickets.keys()].filter(inScope);
  const personAsks = want === undefined ? personAskCount(db) : scopeIds.reduce((n, id) => n + (openAsks.get(`${id}:person`) ?? 0), 0);
  const toReview = scopeIds.filter((id) => {
    const t = tickets.get(id) as TicketRow;
    return t.status === "review" && t.outcome !== "asked" && !openAsks.get(`${id}:person`);
  }).length;

  // Work items: what Radar or the person handed out in the window, and what's open or running in scope.
  const handed = new Map<string, LaneEvent>();
  for (const e of events)
    if ((e.kind === "filed" || e.kind === "queued") && (e.lane === "radar" || e.lane === "you")) handed.set(e.ticket as string, e);
  const itemIds = new Set([...handed.keys(), ...agents.map((a) => a.ticket)]);
  const phase = (st: string): WorkItem["phase"] =>
    st === "in_progress" ? "in_progress" : st === "done" || st === "cancelled" ? "done" : "pending";
  const items: WorkItem[] = [...itemIds]
    .filter((id) => tickets.has(id))
    .map((id) => {
      const t = tickets.get(id) as TicketRow;
      const h = handed.get(id);
      const tone = toneOf(t, asksOn(id));
      const waitsOn =
        openAsks.get(`${id}:person`) || (t.status === "review" && t.outcome !== "asked" && tone === "waiting")
          ? "you"
          : openAsks.get(`${id}:lead`)
            ? "radar"
            : null;
      return {
        id,
        title: t.title,
        tone,
        status: t.status,
        phase: phase(t.status),
        stream: streamOfId(id),
        role: roleOfRow(t),
        waitsOn,
        by: h ? (h.lane === "you" ? "you" : "Radar") : null,
        at: h?.at ?? null,
        agent: lanes.has(workerLane(id)) ? workerLane(id) : null,
        brief: (t.brief ?? "").replace(/\s+/g, " ").trim().slice(0, 280),
      };
    });
  const order = (i: WorkItem) =>
    i.waitsOn === "you"
      ? 0
      : i.tone === "failed"
        ? 1
        : i.waitsOn === "radar"
          ? 2
          : i.phase === "in_progress"
            ? 3
            : i.phase === "pending"
              ? 4
              : 5;
  items.sort((a, b) => order(a) - order(b) || (b.at ?? 0) - (a.at ?? 0));

  const byStream = new Map<string, string[]>();
  for (const a of shown) byStream.set(a.stream ?? GENERAL, [...(byStream.get(a.stream ?? GENERAL) ?? []), a.id]);
  const titleOf = (n: string) => (n === GENERAL ? "Everything no stream matches" : (streams.find((x) => x.name === n)?.title ?? ""));
  const messages = keptEvents.filter(
    (e) => e.kind === "asked" || e.kind === "answered" || e.kind === "told" || e.kind === "handback",
  ).length;
  const gaps: string[] = [];
  if (agents.some((a) => a.running && !a.live))
    gaps.push(
      "a running agent whose harness doesn't report its context mid-run (or hasn't made a request yet) shows its last finished run's context, or none",
    );
  gaps.push("Radar's own context is the last the ledger recorded for a lead session (it's folded when the session ends), not live");
  return {
    since,
    until: now,
    range,
    stream: o.stream ?? null,
    radar: {
      state: leadAt && now - leadAt < 10 * 60_000 ? "working" : "idle",
      lastAt: leadAt ?? null,
      doing: lastR?.text ?? "",
      filed: mineR.filter((e) => e.kind === "filed").length,
      queued: mineR.filter((e) => e.kind === "queued").length,
      answered: mineR.filter((e) => e.kind === "answered").length,
      told: mineR.filter((e) => e.kind === "told").length,
      waiting: { asks: personAsks, review: toReview },
      context: lead ? { tokens: lead.context, window: windowOf(lead.config), at: lead.at } : null,
    },
    streams: [...byStream.entries()]
      .map(([name, list]) => ({ name, title: titleOf(name), agents: list }))
      .sort((a, b) => (a.name === GENERAL ? 1 : b.name === GENERAL ? -1 : a.name.localeCompare(b.name))),
    agents: shown,
    events: keptEvents,
    delegations: delegations.filter((d) => kept.has(d.fromSeq) && kept.has(d.toSeq)),
    spans: spans.filter((x) => lanes.has(x.lane)),
    items,
    tiles: { agents: agents.length, running: agents.filter((a) => a.running).length, items: items.length, messages },
    hiddenAgents: agents.length - shown.length,
    gaps,
  };
}

/** One worker, for its panel (the stream page, the ticket page): `radar peek`'s view, with what it runs on spelled
 *  out, the machine and whether that machine is heard from, its context against its window (live from its stream when
 *  the harness reports it), its last step, and its PR and round. A worker on another machine reads the same: the hub
 *  keeps its output (`/run/output`), its steps (`/run/events`) and its live context (`/run/live`). */
export type WorkerView = Peek & {
  config: { harness: string; connection: string | null; model: string | null; effort: string | null } | null;
  machineOnline: boolean | null;
  context: { tokens: number; window: number | null; at: number; live: boolean } | null;
  lastStep: { what: string; kind: string; at: number } | null;
  pr: { key: string; number: number; url: string; state: string; rounds: number } | null;
};

export function workerView(c: { db: Db; home: Home }, ticket: string, lines = 60): WorkerView {
  const p = peek(c, ticket, lines);
  const { db } = c;
  let config: WorkerView["config"] = null;
  let window: number | null = null;
  if (p.route) {
    try {
      const r = parseRoute(p.route);
      config = { harness: r.harness, connection: r.connection, model: r.model, effort: r.effort };
      window = modelInfo(r).context ?? null;
    } catch {
      config = null;
    }
  }
  const m = p.machine && p.machine !== LOCAL ? getMachine(db, p.machine) : null;
  const live = p.running ? liveRows(db).get(ticket) : undefined;
  const led = live ? undefined : runLastContext(db, ticket, p.epoch);
  const step = runLastStep(db, ticket, p.epoch);
  const pr = ticketPr(db, ticket);
  return {
    ...p,
    config,
    machineOnline: p.machine === null ? null : p.machine === LOCAL ? true : (m?.online ?? false),
    context: live
      ? { tokens: live.context, window, at: live.at, live: true }
      : led
        ? { tokens: led.context, window, at: led.at, live: false }
        : null,
    lastStep: step ?? null,
    pr: pr ? { ...pr, rounds: roundsRun(db, pr.key) } : null,
  };
}
