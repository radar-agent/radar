// The work graph and the workstream pages (/api/graph, /api/streams, /api/streams/<name>): every ticket in a scope,
// done ones too, with its blockers, its worker and where it stands. Read-only; the same tables the CLI reads.

import type { Db } from "../data/db.ts";
import {
  currentRunContext,
  currentRunLedger,
  filedBy,
  type GraphTicket,
  graphEdges,
  graphTickets,
  liveRuns,
  openAsksByTicket,
  queuedBy,
  roleConfigs,
  roundsByPr,
  streamNews,
  tellCount,
  tellsTo,
  ticketPrs,
  timelineEvents,
} from "../data/queries/work.ts";
import * as slots from "../data/tables/slots.ts";
import { type Config, DEFAULT_CONFIG } from "../lib/config.ts";
import { nowMs } from "../lib/time.ts";
import { autonomyOf, type Hold, holdOf, LEVELS } from "../tasks/autonomy.ts";
import { streamStates } from "../tasks/drive.ts";
import { roleShown } from "../tasks/stage-roles.ts";
import { GENERAL, getStream, listStreams, type Stream, streamCounts, streamOf, streamWarnings } from "../tasks/streams.ts";
import { isLead, readyTickets } from "../tasks/tickets.ts";
import { type RequestGroup, usageReport } from "../usage/report.ts";

/** Where a ticket stands, as one of the graph's colours. */
export type Tone = "queued" | "working" | "waiting" | "done" | "failed" | "cancelled";
export const TONES: Tone[] = ["queued", "working", "waiting", "done", "failed", "cancelled"];

export type Scope = { kind: "all" } | { kind: "stream"; name: string } | { kind: "epic"; id: string } | { kind: "repo"; name: string };

export class ScopeError extends Error {
  override name = "ScopeError";
}

export function parseScope(s: string | undefined): Scope {
  if (!s) return { kind: "all" };
  const [k, ...rest] = s.split(":");
  const v = rest.join(":");
  if (!v) throw new ScopeError("scope is stream:<name>, epic:<id> or repo:<name>, or none for everything");
  if (k === "stream") return { kind: "stream", name: v };
  if (k === "epic") return { kind: "epic", id: v };
  if (k === "repo") return { kind: "repo", name: v };
  throw new ScopeError(`no scope ${k}: it's stream:<name>, epic:<id> or repo:<name>`);
}

export type GraphNode = {
  id: string;
  title: string;
  type: string;
  status: string;
  tone: Tone;
  ready: boolean;
  priority: number;
  repo: string | null;
  role: string;
  stream: string | null;
  epic: string | null;
  attempts: number;
  error: string | null;
  updated: number;
  asks: number;
  /** Its worker, while one has it: when it started, on what, and where. */
  worker: { started: number; route: string | null; machine: string | null } | null;
  pr: { key: string; url: string; state: string; rounds: number } | null;
};
export type GraphEdge = { src: string; dst: string; kind: "blocks" | "parent_of" };
export type Graph = { scope: string; nodes: GraphNode[]; edges: GraphEdge[]; hiddenDone: number };

type Row = GraphTicket;

const OPEN = (s: string) => s !== "done" && s !== "cancelled";

export function toneOf(t: Pick<Row, "status" | "last_error" | "assignee">, asks: number): Tone {
  if (t.status === "done") return "done";
  if (t.status === "cancelled") return "cancelled";
  if (t.status === "in_progress") return "working";
  if (t.status === "review" || asks) return "waiting";
  if (t.status === "backlog" && t.last_error && t.assignee !== "lead") return "failed";
  return "queued";
}

/** Every ticket in a scope, with the relations between them. Done tickets older than `doneDays` are left out (and
 *  counted), so a long-lived repo's graph stays readable; 0 keeps them all. */
export function workGraph(db: Db, scope: Scope, o: { doneDays?: number; now?: number } = {}): Graph {
  const now = o.now ?? nowMs();
  const streams = listStreams(db);
  const all = graphTickets(db);
  const rels: GraphEdge[] = graphEdges(db);
  const parent = new Map<string, string>();
  for (const r of rels) if (r.kind === "parent_of") parent.set(r.dst, r.src);
  const epicOf = (id: string): string | null => {
    let at = id;
    for (let i = 0; i < 8; i++) {
      const up = parent.get(at);
      if (!up) return null;
      const t = byId.get(up);
      if (t?.type === "epic") return up;
      at = up;
    }
    return null;
  };
  const byId = new Map(all.map((t) => [t.id, t]));
  const streamCache = new Map<string, string | null>();
  const streamOfId = (t: Row) => {
    if (!streamCache.has(t.id)) streamCache.set(t.id, streamOf(db, { ...t, labels: JSON.parse(t.labels) as string[] }, streams).stream);
    return streamCache.get(t.id) ?? null;
  };
  let inScope: Row[];
  if (scope.kind === "all") inScope = all;
  else if (scope.kind === "repo") inScope = all.filter((t) => t.repo === scope.name);
  else if (scope.kind === "stream") {
    if (scope.name !== GENERAL && !streams.some((s) => s.name === scope.name))
      throw new ScopeError(`no stream ${scope.name} (radar stream list)`);
    const want = scope.name === GENERAL ? null : scope.name;
    inScope = all.filter((t) => streamOfId(t) === want);
  } else {
    if (!byId.has(scope.id)) throw new ScopeError(`no ticket ${scope.id}`);
    const under = new Set([scope.id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const r of rels)
        if (r.kind === "parent_of" && under.has(r.src) && !under.has(r.dst)) {
          under.add(r.dst);
          grew = true;
        }
    }
    inScope = all.filter((t) => under.has(t.id));
  }
  const days = o.doneDays ?? (scope.kind === "all" || scope.kind === "repo" ? 7 : 0);
  const cutoff = days > 0 ? now - days * 86_400_000 : -Infinity;
  const kept = inScope.filter((t) => OPEN(t.status) || t.updated_at >= cutoff);
  const ids = new Set(kept.map((t) => t.id));
  const ready = new Set(readyTickets(db, now).map((t) => t.id));
  const asks = new Map(openAsksByTicket(db).map((r) => [r.ticket, r.n]));
  const workers = new Map(liveRuns(db).map((w) => [w.ticket, w]));
  const prs = new Map<string, { key: string; url: string; state: string }>();
  for (const { ticket, ...p } of ticketPrs(db)) prs.set(ticket, p);
  const rounds = new Map(roundsByPr(db).map((r) => [r.pr, r.n]));
  const nodes: GraphNode[] = kept.map((t) => {
    const w = workers.get(t.id);
    const p = prs.get(t.id);
    const a = asks.get(t.id) ?? 0;
    return {
      id: t.id,
      title: t.title,
      type: t.type,
      status: t.status,
      tone: toneOf(t, a),
      ready: t.type !== "epic" && ready.has(t.id),
      priority: t.priority,
      repo: t.repo,
      role:
        t.type === "epic"
          ? "epic"
          : (workers.get(t.id)?.role ?? roleShown(db, { ...t, labels: JSON.parse(t.labels) as string[] } as never, streams)),
      stream: scope.kind === "stream" ? (scope.name === GENERAL ? null : scope.name) : streamOfId(t),
      epic: epicOf(t.id),
      attempts: t.attempts,
      error: t.last_error,
      updated: t.updated_at,
      asks: a,
      worker: w ? { started: w.started_at, route: w.route, machine: w.machine } : null,
      pr: p ? { ...p, rounds: rounds.get(p.key) ?? 0 } : null,
    };
  });
  const edges = rels.filter((r) => ids.has(r.src) && ids.has(r.dst));
  return { scope: scopeText(scope), nodes, edges, hiddenDone: inScope.length - kept.length };
}

const scopeText = (s: Scope) => (s.kind === "all" ? "" : `${s.kind}:${"name" in s ? s.name : s.id}`);

export type Counts = {
  tickets: number;
  open: number;
  running: number;
  ready: number;
  waiting: number;
  done: number;
  failed: number;
  cancelled: number;
};

function counts(nodes: GraphNode[]): Counts {
  const n = (f: (x: GraphNode) => boolean) => nodes.filter(f).length;
  return {
    tickets: nodes.length,
    open: n((x) => OPEN(x.status)),
    running: n((x) => x.tone === "working"),
    ready: n((x) => x.ready),
    waiting: n((x) => x.tone === "waiting"),
    done: n((x) => x.tone === "done"),
    failed: n((x) => x.tone === "failed"),
    cancelled: n((x) => x.tone === "cancelled"),
  };
}

export type StreamSummary = Pick<Stream, "name" | "title" | "reserve" | "cap" | "lend" | "priority"> & {
  open: number;
  running: number;
  ready: number;
  held: HeldView | null;
};

/** A hold as the pages show it: why, since, until (null: until resumed), its scope (all: everything, rounds on open
 *  PRs included; else new work only) and who held it. */
export type HeldView = { why: string; since: number; until: number | null; all: boolean; by: string | null };

export const heldView = (h: Hold): HeldView | null =>
  h.held_since !== null ? { why: h.held_why ?? "", since: h.held_since, until: h.held_until, all: h.held_all, by: h.held_by } : null;

/** Every stream with its open, running and ready counts and its hold, then General. */
export function streamList(db: Db, cfg: Pick<Config, "generalHold"> = DEFAULT_CONFIG): StreamSummary[] {
  const all = listStreams(db);
  const n = streamCounts(db, new Set(readyTickets(db, nowMs()).map((t) => t.id)), all);
  const zero = { open: 0, running: 0, ready: 0 };
  return [
    ...all.map((s) => ({
      name: s.name,
      title: s.title,
      reserve: s.reserve,
      cap: s.cap,
      lend: s.lend,
      priority: s.priority,
      ...(n.get(s.name) ?? zero),
      held: heldView(holdOf(cfg, s)),
    })),
    {
      name: GENERAL,
      title: "Everything no stream matches",
      reserve: 0,
      cap: null,
      lend: false,
      priority: 0,
      ...(n.get(null) ?? zero),
      held: heldView(holdOf(cfg, null)),
    },
  ];
}

/** `by`: who handed the ticket out, its last queueing or else its filing: Radar (the lead), you, or another agent. */
export type RoleRow = {
  role: string;
  routes: string[];
  done: number;
  failed: number;
  total: number;
  tickets: { id: string; tone: Tone; title: string; by: "radar" | "you" | "agent" }[];
};
export type AgentNow = {
  ticket: string;
  title: string;
  role: string;
  route: string | null;
  machine: string | null;
  started: number;
  /** From the ledger, once the run's transcript is folded (at its end): its requests, tokens, and the last window. */
  requests: number;
  tokens: number;
  context: number;
};
export type Message = { at: number; ticket: string; sender: string; text: string; kind: string };

export type StreamPage = {
  stream: {
    name: string;
    title: string;
    reserve: number;
    cap: number | null;
    lend: boolean;
    priority: number;
    land: string | null;
    checkouts: Record<string, number>;
    match: Stream["match"];
  } | null;
  general: boolean;
  counts: Counts & { messages: number };
  /** Checkouts the stream holds per repo, and how many are leased now. */
  held: { repo: string; reserved: number; leased: number }[];
  warnings: string[];
  graph: Graph;
  roles: RoleRow[];
  agents: AgentNow[];
  timeline: Message[];
  usage: RequestGroup[];
  /** Where it's going and how far Radar drives it (docs/plans/driving.md): shown in the page's header. */
  drive: StreamDrive;
};

export type StreamDrive = {
  goal: string;
  milestone: string;
  done_when: string;
  /** The level that applies (never above the ceiling), its name, the ceiling, whether the person pinned it. */
  autonomy: { level: number; name: string; ceiling: number; pinned: boolean };
  held: HeldView | null;
  /** Nothing of its own ready or running, with a reason to be working (src/tasks/drive.ts). */
  starved: boolean;
  /** The latest news about it from the last day (starved, a dead chain, parked work, a hold past its date). */
  news: { kind: string; at: number; to: string; text: string } | null;
};

/** A stream's (null: General's) header facts for its page. */
export function streamDrive(
  db: Db,
  cfg: Pick<Config, "maxWorkers" | "autonomy" | "autonomyMax" | "autonomyPinned" | "generalHold">,
  s: Stream | null,
  now = nowMs(),
): StreamDrive {
  const a = autonomyOf(cfg, s);
  const st = streamStates(db, cfg, now).states.find((x) => (x.stream?.name ?? null) === (s?.name ?? null));
  const ev = streamNews(db, now - 86_400_000, GENERAL, s?.name ?? GENERAL);
  const p = ev ? (JSON.parse(ev.payload) as { to?: string; text?: string }) : null;
  const h = holdOf(cfg, s);
  return {
    goal: s?.goal ?? "",
    milestone: s?.milestone ?? "",
    done_when: s?.done_when ?? "",
    autonomy: { level: a.effective, name: LEVELS[a.effective] ?? "", ceiling: a.max, pinned: a.pinned },
    held: heldView(h),
    starved: st?.starved ?? false,
    news: ev && p ? { kind: ev.kind, at: ev.at, to: p.to ?? "lead", text: p.text ?? "" } : null,
  };
}

/** Everything a stream's page shows (`general` for General). */
export function streamPage(
  db: Db,
  name: string,
  o: {
    doneDays?: number;
    now?: number;
    cfg?: Pick<Config, "maxWorkers" | "autonomy" | "autonomyMax" | "autonomyPinned" | "generalHold">;
  } = {},
): StreamPage {
  const s = name === GENERAL ? null : getStream(db, name);
  if (name !== GENERAL && !s) throw new ScopeError(`no stream ${name} (radar stream list)`);
  const graph = workGraph(db, { kind: "stream", name }, o);
  const ids = graph.nodes.map((n) => n.id);
  const roles = new Map<string, RoleRow>();
  const handedBy = new Map<string, string>();
  for (const r of filedBy(db, ids)) handedBy.set(r.id, r.actor);
  for (const r of queuedBy(db, ids)) handedBy.set(r.ticket, r.actor);
  const byOf = (id: string): "radar" | "you" | "agent" => {
    const a = handedBy.get(id) ?? "";
    return isLead(a) ? "radar" : a.startsWith("human:") ? "you" : "agent";
  };
  for (const n of graph.nodes.filter((x) => x.type !== "epic")) {
    const r = roles.get(n.role) ?? { role: n.role, routes: [], done: 0, failed: 0, total: 0, tickets: [] };
    r.total++;
    if (n.tone === "done") r.done++;
    if (n.tone === "failed" || n.attempts > 0) r.failed++;
    if (n.worker?.route && !r.routes.includes(n.worker.route)) r.routes.push(n.worker.route);
    r.tickets.push({ id: n.id, tone: n.tone, title: n.title, by: byOf(n.id) });
    roles.set(n.role, r);
  }
  // The routes each role ran on in this stream, from the ledger (newest first), for roles with nobody running now.
  for (const row of roleConfigs(db, ids)) {
    const r = roles.get(row.role);
    if (r && !r.routes.includes(row.config)) r.routes.push(row.config);
  }
  const agents: AgentNow[] = graph.nodes
    .filter((n) => n.worker)
    .map((n) => {
      const w = n.worker as NonNullable<GraphNode["worker"]>;
      const led = currentRunLedger(db, n.id);
      const last = currentRunContext(db, n.id);
      return {
        ticket: n.id,
        title: n.title,
        role: n.role,
        route: w.route,
        machine: w.machine,
        started: w.started,
        requests: led.requests,
        tokens: led.tokens,
        context: last?.context ?? 0,
      };
    });
  const tells: Omit<Message, "kind">[] = tellsTo(db, ids);
  const evs: (Omit<Message, "text"> & { payload: string })[] = timelineEvents(db, ids);
  const timeline = [
    ...tells.map((m) => ({ ...m, kind: "tell" })),
    ...evs.map(({ payload, ...e }) => ({ ...e, text: eventText(e.kind, payload) })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 60);
  const messages = tellCount(db, ids);
  const held = s
    ? Object.entries(s.checkouts).map(([repo, reserved]) => ({
        repo,
        reserved,
        leased: slots.count(db, { repo, stream: s.name, state: "leased" }),
      }))
    : [];
  const usage = usageReport(db, "role", { stream: name });
  return {
    stream: s
      ? {
          name: s.name,
          title: s.title,
          reserve: s.reserve,
          cap: s.cap,
          lend: s.lend,
          priority: s.priority,
          land: s.land,
          checkouts: s.checkouts,
          match: s.match,
        }
      : null,
    general: !s,
    counts: { ...counts(graph.nodes), messages },
    held,
    warnings: s ? streamWarnings(db, s) : [],
    graph,
    roles: [...roles.values()].sort((a, b) => b.total - a.total),
    agents,
    timeline,
    usage: usage.kind === "requests" ? usage.rows : [],
    drive: streamDrive(db, o.cfg ?? DEFAULT_CONFIG, s, o.now),
  };
}

function eventText(kind: string, payload: string): string {
  let p: Record<string, unknown> = {};
  try {
    p = JSON.parse(payload) as Record<string, unknown>;
  } catch {}
  const s = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
  switch (kind) {
    case "created":
      return `filed${s("title") ? `: ${s("title")}` : ""}`;
    case "claimed":
      return "a worker took it";
    case "handback":
      return "handed back for the review gate";
    case "gate":
      return `review gate: ${s("status")}${typeof p.blocking === "number" && p.blocking ? `, ${p.blocking} blocking` : ""}`;
    case "pr_round":
      return `PR round ${p.round ?? ""} on ${s("pr")}`;
    case "asked":
      return `asked you${s("question") ? `: ${s("question")}` : ""}`;
    case "landed":
      return `landed on ${s("onto")}`;
    case "released":
      return p.parked ? `parked${s("error") ? `: ${s("error")}` : ""}` : `released to ${s("to")}${s("error") ? `: ${s("error")}` : ""}`;
    default:
      return kind;
  }
}
