// The home page's summary (/api/home): the whole system at a glance, each part a line or two that links to its page.
// What waits on the person comes first; anything healthy and unremarkable is left out or reduced to a count, so a
// quiet day is a short page (docs/VISION.md: the person's attention is the scarcest budget). Read-only, from the same
// tables and functions the other pages use: a count here is the length of the list it links to.

import type { Db } from "../data/db.ts";
import { exitAccountsSince, machinesLastSeen, runningWorkers, usageSince as usageRows } from "../data/queries/home.ts";
import { budgetHold } from "../harness/catalog.ts";
import { agentsFailing, heldNow, scopeText } from "../harness/holds.ts";
import { inboxItems, type Kind, labelOf } from "../inbox/inbox.ts";
import { type Config, loadConfig } from "../lib/config.ts";
import { point } from "../lib/modules.ts";
import { local, nowMs, systemZone } from "../lib/time.ts";
import { healthRows } from "../machines/health.ts";
import { LOCAL, listMachines } from "../machines/machines.ts";
import { allVitals, vitalAlerts } from "../machines/vitals.ts";
import { BLOCKED_BY_HOST, listPrs, prStatus, shepherdOffNote } from "../prs/prs.ts";
import type { Ctx } from "../resources/registry.ts";
import { holdOf, holdOverdue } from "../tasks/autonomy.ts";
import { roleShown } from "../tasks/stage-roles.ts";
import { GENERAL, listStreams, streamOf } from "../tasks/streams.ts";
import { type GraphNode, type StreamDrive, streamDrive, workGraph } from "./work.ts";

export type HomeStream = {
  name: string;
  title: string;
  goal: string;
  milestone: string;
  done_when: string;
  /** Its tickets (epics aside) by where each stands: the progress bar. */
  total: number;
  done: number;
  running: number;
  ready: number;
  waiting: number;
  failed: number;
  queued: number;
  cancelled: number;
  held: StreamDrive["held"];
  /** Held past its date, or for over a week with none. */
  overdue: boolean;
  starved: boolean;
  autonomy: StreamDrive["autonomy"];
  news: StreamDrive["news"];
};

export type HomeWorker = {
  ticket: string;
  title: string;
  role: string;
  machine: string;
  route: string | null;
  started: number;
  stream: string | null;
};
export type HomePr = { key: string; title: string; url: string; ticket: string | null; kind: "ours" | "review"; why: string };
/** Something broken: Radar breaking its own rule, a hold past its date, a connection held at a limit or a cap. */
export type Broken = {
  kind: "invariant" | "hold-overdue" | "held" | "capped" | "failing";
  /** An invariant's name, on its item: what acknowledging it names (`at` is its latest break, what it covers). */
  invariant?: string;
  text: string;
  href: string;
  at: number;
  until: number | null;
};

/** What modules add to Home's broken list, read on each load. */
export const HOME_BROKEN = point<(c: Ctx, now: number) => Broken[]>("home-broken");

export type HomeSummary = {
  at: number;
  inbox: {
    count: number;
    byKind: Partial<Record<Kind, number>>;
    top: { kind: Kind; label: string; id: string; title: string; since: number; ticket: string | null } | null;
  };
  broken: Broken[];
  streams: HomeStream[];
  workers: { running: number; max: number; byMachine: { machine: string; running: number }[]; list: HomeWorker[] };
  /** watchOnly: new PRs default to only watched; why, and how many of Radar's need work because of it. */
  prs: {
    open: number;
    yours: HomePr[];
    fixing: number;
    waiting: number;
    watchOnly: { at: number | null; by: string | null; idle: number } | null;
  };
  machines: {
    total: number;
    online: number;
    offline: { name: string; lastSeen: number | null }[];
    /** Switched off by the person. */
    off: string[];
    /** A repo's setup step failing on a machine, until it's tried again. */
    unhealthy: { machine: string; repo: string; step: string; until: number }[];
    /** An online machine whose vitals need a look (CPU, memory, disk, Docker's disk: src/machines/vitals.ts). */
    strained: { machine: string; alerts: string[] }[];
  };
  usage: { today: { tokens: number; activeMs: number; requests: number }; week: { tokens: number; activeMs: number; requests: number } };
};

/** Which inbox item matters most: a call only the person can make, then work handed back, then what failed, then the
 *  rest; within a kind, the one waiting longest. */
/** Which item Home puts first: asks, then what a module waits on the person for (a message to send), then the rest. */
const CORE_RANK: Record<string, number> = { ask: 0, review: 2, parked: 3, machine: 4, rule: 5, flag: 6 };
const rankOf = (k: Kind) => CORE_RANK[k] ?? 1;

/** Local midnight `days` days from the day `ms` is in. */
function midnight(ms: number, days = 0): number {
  const z = Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(systemZone(ms));
  return z.toPlainDate().add({ days }).toZonedDateTime({ timeZone: z.timeZoneId }).epochMilliseconds;
}

function usageSince(db: Db, since: number) {
  // Active time as Insights counts it: each session's span, from its first request to the end of its last.
  const r = usageRows(db, since);
  return { tokens: r.tokens, activeMs: Math.round(r.ms), requests: r.requests };
}

/** Why an open PR needs the person, or null when it doesn't (Radar is on it, or it waits on someone else). */
function prNeed(kind: string, shepherd: boolean, s: NonNullable<ReturnType<typeof prStatus>>): string | null {
  const waiting = s.waiting.replace(/^not followed: /, "");
  if (/^approved and green/.test(waiting)) return "approved and green: ready for you to merge";
  if (/^approved and can merge/.test(waiting) || waiting === BLOCKED_BY_HOST) return waiting;
  if (/^stepping back/.test(s.waiting)) return `${s.waiting}: Radar stopped sending rounds`;
  if (kind === "review")
    return s.waiting.startsWith("green") || s.settled ? "your review is requested" : `your review is requested (${s.waiting})`;
  if (!shepherd && s.items.length) return `${s.items.length} thing${s.items.length === 1 ? "" : "s"} to fix, and Radar only watches it`;
  return null;
}

export function homeSummary(c: Ctx, now = nowMs()): HomeSummary {
  const db = c.db;
  const cfg = c.cfg;

  // What waits on the person.
  const items = inboxItems(c);
  const byKind: Partial<Record<Kind, number>> = {};
  for (const i of items) byKind[i.kind] = (byKind[i.kind] ?? 0) + 1;
  const top = [...items].sort((a, b) => rankOf(a.kind) - rankOf(b.kind) || a.since - b.since)[0];

  // Each workstream, General when it has open work.
  const streams: HomeStream[] = [];
  // One graph of every ticket, grouped by the stream each is in, rather than a graph per stream.
  const byStream = new Map<string | null, GraphNode[]>();
  for (const n of workGraph(db, { kind: "all" }, { now, doneDays: 0 }).nodes)
    if (n.type !== "epic") {
      const list = byStream.get(n.stream);
      if (list) list.push(n);
      else byStream.set(n.stream, [n]);
    }
  for (const s of [...listStreams(db), null]) {
    const name = s?.name ?? GENERAL;
    const t = byStream.get(s?.name ?? null) ?? [];
    const n = (f: (x: (typeof t)[number]) => boolean) => t.filter(f).length;
    const open = n((x) => x.tone !== "done" && x.tone !== "cancelled");
    if (!s && !open && holdOf(cfg, null).held_since === null) continue;
    const d = streamDrive(db, cfg, s, now);
    streams.push({
      name,
      title: s?.title ?? "Everything no stream matches",
      goal: d.goal,
      milestone: d.milestone,
      done_when: d.done_when,
      total: t.length,
      done: n((x) => x.tone === "done"),
      running: n((x) => x.tone === "working"),
      ready: n((x) => x.ready),
      waiting: n((x) => x.tone === "waiting"),
      failed: n((x) => x.tone === "failed"),
      queued: n((x) => x.tone === "queued"),
      cancelled: n((x) => x.tone === "cancelled"),
      held: d.held,
      overdue: holdOverdue(holdOf(cfg, s), now),
      starved: d.starved,
      autonomy: d.autonomy,
      news: d.news,
    });
  }

  // Who's working, and where.
  const all = listStreams(db);
  const rows = runningWorkers(db, LOCAL);
  const list: HomeWorker[] = rows.map((r) => ({
    ticket: r.ticket,
    title: r.title,
    role: r.role ?? roleShown(db, { ...r, id: r.ticket, stage: null } as never, all),
    machine: r.machine,
    route: r.route,
    started: r.started_at,
    stream: streamOf(db, { ...r, id: r.ticket }, all).stream,
  }));
  const perMachine = new Map<string, number>();
  for (const w of list) perMachine.set(w.machine, (perMachine.get(w.machine) ?? 0) + 1);

  // Pull requests: the ones that need the person; the rest as counts.
  const yours: HomePr[] = [];
  let fixing = 0;
  let waiting = 0;
  const prs = listPrs(db, { open: true });
  // The settings as they are now: the web UI changes config.json without changing the settings it started with.
  const off = shepherdOffNote(db, c.home ? loadConfig(c.home) : cfg);
  const watchOnly = off ? { at: off.at, by: off.by, idle: off.idle.length } : null;
  for (const r of prs) {
    const s = prStatus(r);
    if (!s) continue;
    const why = prNeed(r.kind, Boolean(r.shepherd), s);
    if (why) yours.push({ key: r.key, title: s.snap.title || r.title, url: r.url, ticket: r.ticket, kind: r.kind, why });
    else if (r.shepherd && s.items.length) fixing++;
    else waiting++;
  }

  // Machines: online, offline, switched off, a repo's setup failing on one.
  const machines = listMachines(db);
  const vitals = allVitals(db);
  const seen = new Map(machinesLastSeen(db).map((r) => [r.name, r.last_seen]));
  // Online is the machine record's own rule (joined, and heard from lately), so this page and the Machines page agree.
  const unhealthy = healthRows(db)
    .filter((h) => h.retry_at > now)
    .map((h) => ({ machine: h.machine, repo: h.repo, step: h.step, until: h.retry_at }));

  // What's broken.
  const broken: Broken[] = HOME_BROKEN.list().flatMap((f) => f(c, now));
  for (const s of streams.filter((x) => x.overdue && x.held))
    broken.push({
      kind: "hold-overdue",
      text: `${s.name} is still held${s.held?.until ? `, past ${local(s.held.until, "date")}` : " after a week"}${s.held?.why ? `: ${s.held.why}` : ""}`,
      href: `#/streams/${encodeURIComponent(s.name)}`,
      at: s.held?.since ?? now,
      until: s.held?.until ?? null,
    });
  const accounts = new Set(exitAccountsSince(db, now - 7 * 86_400_000));
  for (const a of Object.keys(cfg.catalog?.connections ?? {})) accounts.add(a);
  for (const h of heldNow(db, now, [...accounts]).sort((x, y) => scopeText(x).localeCompare(scopeText(y))))
    if (h.kind !== "crash")
      broken.push({
        kind: "held",
        text: `${scopeText(h)} is held: ${h.kind === "limit" ? (h.model ? "the model's own usage limit" : "a usage limit") : "not logged in"}, until ${local(h.until, "time")}`,
        href: "#/models",
        at: h.since,
        until: h.until,
      });
  for (const a of [...accounts].sort()) {
    const cap = budgetHold(db, cfg as Config, a, now);
    if (cap)
      broken.push({
        kind: "capped",
        text: `${a} is held at its cap (${cap.why}) until ${local(cap.until)}`,
        href: "#/models",
        at: now,
        until: cap.until,
      });
  }
  const crash = agentsFailing(db, now);
  if (crash?.kind === "crash")
    broken.push({
      kind: "failing",
      text: `Workers are held: agents keep dying as they start (${crash.why.split("\n")[0]})`,
      href: "#/models",
      at: crash.since,
      until: crash.until,
    });

  return {
    at: now,
    inbox: {
      count: items.length,
      byKind,
      top: top
        ? { kind: top.kind, label: labelOf(top.kind), id: top.id, title: top.title, since: top.since, ticket: top.ticket ?? null }
        : null,
    },
    broken,
    streams,
    workers: {
      running: list.length,
      max: cfg.maxWorkers,
      byMachine: [...perMachine].map(([machine, running]) => ({ machine, running })),
      list,
    },
    prs: { open: prs.length, yours, fixing, waiting, watchOnly },
    machines: {
      total: machines.length,
      online: machines.filter((m) => m.enabled && m.online).length,
      offline: machines.filter((m) => m.enabled && !m.online).map((m) => ({ name: m.name, lastSeen: seen.get(m.name) ?? null })),
      off: machines.filter((m) => !m.enabled).map((m) => m.name),
      unhealthy,
      strained: machines
        .filter((m) => m.enabled && m.online)
        .flatMap((m) => {
          const alerts = vitalAlerts(vitals.get(m.kind === "local" ? "local" : m.name)?.sample ?? null);
          return alerts.length ? [{ machine: m.name, alerts }] : [];
        }),
    },
    usage: { today: usageSince(db, midnight(now)), week: usageSince(db, midnight(now, -6)) },
  };
}
