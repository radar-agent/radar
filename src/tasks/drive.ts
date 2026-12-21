// News about what isn't happening (docs/plans/driving.md). Each conductor tick, plain code (no model) looks for:
//
//   starved      a stream with nothing of its own ready or running for STARVED_MS, not held, with a reason to be
//                working (workers it reserves, or a milestone not met; an on-demand stream has none: it runs work as
//                it arrives, and has nothing of its own to plan). What its workers are doing doesn't count: a
//                lending stream's idle reserve may be busy with General's work. General (no reserve, no milestone) is
//                starved when it has nothing ready or running, isn't held, and this machine has a worker idle. A stream
//                whose open work all waits on the person (handed back for their review or merge, or asking them) isn't
//                starved: there's nothing for Radar to start.
//   dead chain   todo tickets blocked by a ticket that isn't moving: in backlog, or waiting on the person for a day.
//   parked       planned work the lead filed that sits in backlog with no blocker and no reason, for over a day.
//   hold over    a stream (General included) held past its --until, or for a week with none.
//
// Where each goes is the stream's autonomy (src/tasks/autonomy.ts): 0 a line on its page only (the event, to: page);
// 1 the person's inbox, as an ask whose answer acts (yes queues the gate, resumes the hold, starts the batch); 2 the
// lead's news. From 3, a starved stream gets a plan pass (src/tasks/planpass.ts, to: plan), which needs neither the
// lead's session nor the person; the lead hears only when a pass found nothing to queue and nothing has changed since. Every one is an event, whatever the level, so the invariants can check it was reported. Each stream's
// starved news repeats only after its state changes (a new spell of idleness, or different work to hand), and at most
// once per REPEAT_MS; the lead hears everything one tick found in one wake (src/lead/wake.ts merges them).
//
// Below level 2 the lead's queued work waits for the person: at level 1 the conductor puts each batch the lead queued
// in the person's inbox, and a yes starts it (batch_approved).

import { type Db, event } from "../data/db.ts";
import { ticketsAskingPerson } from "../data/queries/asks.ts";
import {
  batchDeclinedSince,
  closedSince,
  enteredBacklogAt,
  enteredStatusAt,
  firstEventAt,
  hasOpenBlocker,
  holdOverdueNoted,
  lastEventAtOf,
  lastEventWith,
  oldestPersonAsk,
  openTickets,
  parkedPlannedSince,
  runningAway,
  streamLifeAt,
  stuckBlockers,
  todoDownstream,
} from "../data/queries/conductor.ts";
import * as prs from "../data/tables/prs.ts";
import { createAsk, listAsks } from "../inbox/asks.ts";
import type { Config } from "../lib/config.ts";
import type { Logger } from "../lib/log.ts";
import { local, nowMs } from "../lib/time.ts";
import { type Autonomy, approved, autonomyOf, type Hold, holdOf, holdOverdue, holdText, queuedBy } from "./autonomy.ts";
import { filePlanPass, lastPlan, openPlanPass } from "./planpass.ts";
import { isProposal } from "./proposals.ts";
import { GENERAL, listStreams, type Stream, streamOf } from "./streams.ts";
import { isLead, readyTickets } from "./tickets.ts";

/** How long a stream has nothing going before it's news. */
export const STARVED_MS = 10 * 60_000;
/** The least time between two of a stream's starved reports. */
export const REPEAT_MS = 30 * 60_000;
/** How long the lead's planned work may sit in backlog with no blocker and no reason. */
export const PARKED_MS = 86_400_000;
/** How long a blocker may wait on the person before its chain is dead. */
export const PERSON_WAIT_MS = 86_400_000;

export type Route = "page" | "inbox" | "lead" | "plan";
/** Where news goes at a level: 0 the stream's page, 1 the person's inbox, 2 and up the lead. */
export const routeOf = (level: number): Route => (level <= 0 ? "page" : level === 1 ? "inbox" : "lead");
/** Where a starved stream's news goes: from level 3, a plan pass; below, as routeOf. */
export const starvedRoute = (level: number): Route => (level >= 3 ? "plan" : routeOf(level));

/** Why a stream should be working when it has nothing going (its reserve, its milestone), or null: then it's never
 *  starved. An on-demand stream has no reason: it runs work as it arrives and has nothing of its own to plan. */
export function workReason(s: Stream): string | null {
  if (s.on_demand) return null;
  return s.reserve > 0 ? `its ${plural(s.reserve, "reserved worker")}` : s.milestone ? `its milestone (${s.milestone})` : null;
}

/** "12 min", "3 h", "3 days". */
const dur = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 90 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
};
const quote = (s: string, n = 60) => `"${s.length > n ? `${s.slice(0, n - 1)}…` : s}"`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Open = {
  id: string;
  title: string;
  type: string;
  labels: string[];
  base: string | null;
  repo: string | null;
  stream: string | null;
  status: string;
  claimed_by: string | null;
  created_by: string;
  backlog_why: string | null;
  last_error: string | null;
  assignee: string | null;
  outcome: string | null;
  s: string | null;
};

export type StreamState = {
  /** The stream's name, or `general`. */
  name: string;
  stream: Stream | null;
  autonomy: Autonomy;
  /** Its hold (General's from config); held_since null: not held. */
  hold: Hold;
  running: number;
  ready: number;
  /** Todo tickets that aren't ready (blocked, or waiting on a retry). */
  blocked: number;
  /** Backlog tickets that aren't proposals or parked after failing. */
  planned: number;
  proposals: number;
  /** Nothing of its own ready or running since, or null while it has something. */
  idleSince: number | null;
  /** Why it should be working (its reserve, its milestone; General: an idle worker), or null. */
  reason: string | null;
  lent: boolean;
  idleWorkers: number;
  /** It has open work, and all of it waits on the person: handed back for their review or merge, or asking them. */
  onPerson: boolean;
  starved: boolean;
  /** What a starved report says it has to work with: a new key is a new state. */
  key: string;
};

/** Each stream's state now, General last. */
export function streamStates(
  db: Db,
  cfg: Pick<Config, "maxWorkers" | "autonomy" | "autonomyMax" | "autonomyPinned" | "generalHold">,
  now = nowMs(),
): { states: StreamState[]; open: Open[] } {
  const streams = listStreams(db);
  const open = (openTickets(db) as Omit<Open, "s">[]).map((r) => ({ ...r, s: streamOf(db, r, streams).stream }));
  const ready = new Set(readyTickets(db, now).map((t) => t.id));
  const away = new Set(runningAway(db));
  const here = new Map<string | null, number>();
  for (const t of open) if (t.status === "in_progress" && t.claimed_by && !away.has(t.id)) here.set(t.s, (here.get(t.s) ?? 0) + 1);
  const busy = [...here.values()].reduce((a, b) => a + b, 0);
  const idleWorkers = Math.max(0, cfg.maxWorkers - busy);
  // A lending stream's idle reserve is in General's hands when General runs more than its own share.
  const generalBase = cfg.maxWorkers - streams.reduce((n, s) => n + s.reserve, 0);
  const generalUsed = (here.get(null) ?? 0) + streams.reduce((n, s) => n + Math.max(0, (here.get(s.name) ?? 0) - s.reserve), 0);
  // Recently closed tickets count toward when a stream last had something going.
  const closed = closedSince(db, now - 86_400_000).map((r) => ({ id: r.id, s: streamOf(db, r, streams).stream }));
  const born = firstEventAt(db) ?? now;
  const asking = new Set(ticketsAskingPerson(db));
  // Handed back and not a proposal (the lead decides those): it's with the person, for their review or merge.
  const withPerson = (t: Open) => asking.has(t.id) || (t.status === "review" && !isProposal({ status: t.status, outcome: t.outcome }));
  const states: StreamState[] = [];
  for (const s of [...streams, null]) {
    const name = s?.name ?? null;
    const mine = open.filter((t) => t.s === name);
    const running = mine.filter((t) => t.status === "in_progress" && t.claimed_by).length;
    const readyN = mine.filter((t) => ready.has(t.id)).length;
    const blocked = mine.filter((t) => t.status === "todo" && t.type !== "epic" && !ready.has(t.id)).length;
    const backlog = mine.filter((t) => t.status === "backlog" && !t.last_error && t.type !== "epic");
    const proposals = backlog.filter((t) => t.labels.includes("proposed")).length;
    const autonomy = autonomyOf(cfg, s);
    const going = readyN + running > 0;
    let idleSince: number | null = null;
    if (!going) {
      const ids = [...mine.map((t) => t.id), ...closed.filter((t) => t.s === name).map((t) => t.id)];
      const last = ids.length ? (lastEventAtOf(db, ids) ?? 0) : 0;
      const life = s ? (streamLifeAt(db, s.name) ?? s.created_at) : 0;
      idleSince = Math.max(last, life, born);
    }
    const lent = Boolean(s?.lend && s.reserve > (here.get(s.name) ?? 0) && generalUsed > generalBase);
    const reason = s ? workReason(s) : idleWorkers > 0 ? `${idleWorkers} idle worker(s)` : null;
    const hold = holdOf(cfg, s);
    const work = mine.filter((t) => t.type !== "epic");
    // A ticket its run holds with no worker on it waits on what the run watches (its PR, a reviewer): nothing to start.
    const onPerson = work.length > 0 && work.every((t) => withPerson(t) || (t.status === "in_progress" && !t.claimed_by));
    const starved = idleSince !== null && now - idleSince >= STARVED_MS && reason !== null && hold.held_since === null && !onPerson;
    states.push({
      name: name ?? GENERAL,
      stream: s,
      autonomy,
      hold,
      running,
      ready: readyN,
      blocked,
      planned: backlog.length - proposals,
      proposals,
      idleSince,
      reason,
      lent,
      idleWorkers,
      onPerson,
      starved,
      // Where the news goes is part of it: after a change of level, whoever hears it now hears it once.
      key: JSON.stringify({
        planned: backlog.length - proposals,
        proposals,
        blocked,
        milestone: s?.milestone ?? "",
        to: starvedRoute(autonomy.effective),
      }),
    });
  }
  return { states, open };
}

/** A starved stream's news, in words. */
export function starvedText(st: StreamState, cfg: Pick<Config, "maxWorkers">, now = nowMs()): string {
  const s = st.stream;
  const idle = dur(now - (st.idleSince ?? now));
  const has = `backlog has ${plural(st.planned, "planned ticket")} and ${plural(st.proposals, "proposal")}${st.blocked ? `; ${plural(st.blocked, "todo ticket")}, none ready (blocked)` : ""}`;
  if (!s)
    return `General: nothing ready or running for ${idle}, and ${st.idleWorkers} of this machine's ${cfg.maxWorkers} workers ${st.idleWorkers === 1 ? "is" : "are"} idle; ${has}`;
  return `stream ${s.name}: nothing ready or running for ${idle}${st.lent ? ` (its reserved worker${s.reserve === 1 ? " is" : "s are"} lent to General)` : ""}; ${has}${s.milestone ? `; milestone: ${s.milestone}` : ""}${s.goal ? ` (goal: ${s.goal})` : ""}`;
}

const lastOf = (db: Db, kind: string, field: string, value: string) => {
  const r = lastEventWith(db, kind, field, value);
  return r ? { seq: r.seq, at: r.at, p: r.payload } : null;
};
const openAsk = (db: Db, ref: string) =>
  listAsks(db, { status: "open" }).some((a) => a.context.some((x) => x === ref || x.startsWith(`${ref}|`)));

/** One conductor tick's news. Returns the events it recorded (kind and text), for the log. */
export function driveTick(c: { db: Db; cfg: Config; log?: Logger }, now = nowMs()): { kind: string; to: Route; text: string }[] {
  const out: { kind: string; to: Route; text: string }[] = [];
  const { db, cfg } = c;
  const { states, open } = streamStates(db, cfg, now);
  const byName = new Map(states.map((s) => [s.name, s]));
  const record = (kind: string, to: Route, text: string, p: Record<string, unknown>) => {
    event(db, "conductor", kind, null, { ...p, to, text });
    out.push({ kind, to, text });
    c.log?.info(`drive.${kind}`, `${to === "page" ? "(on its page) " : to === "inbox" ? "(to the person's inbox) " : ""}${text}`);
  };
  const ask = (ref: string, question: string, why: string, options: { choice: string }[] = [], recommend: number | null = null) => {
    if (openAsk(db, ref)) return;
    createAsk(db, "conductor", { question, why, options, recommend, context: [ref] });
  };

  // Starved streams.
  for (const st of states) {
    if (!st.starved) continue;
    const last = lastOf(db, "stream_starved", "stream", st.name);
    const fresh = !last || last.at < (st.idleSince ?? 0) || last.p.key !== st.key;
    if (!fresh || (last && now - last.at < REPEAT_MS)) continue;
    let to = starvedRoute(st.autonomy.effective);
    const what = starvedText(st, cfg, now);
    let plan: string | null = null;
    // A plan pass needs something to plan from: backlog, or a goal or milestone to plan toward. Without, the lead hears.
    if (to === "plan" && st.planned + st.proposals === 0 && !st.stream?.goal && !st.stream?.milestone) to = "lead";
    if (to === "plan") {
      const open = openPlanPass(db, st.name);
      if (open) continue; // its plan pass is on the way
      const last = lastPlan(db, st.name);
      if (last && last.n === 0 && last.key === st.key)
        to = "lead"; // it found nothing, and nothing has changed since
      else plan = filePlanPass(db, st.stream, st.key, now).id;
    }
    if (to === "plan") {
      record("stream_starved", to, `${what}: plan pass ${plan} filed`, {
        stream: st.name,
        key: st.key,
        idle_since: st.idleSince,
        level: st.autonomy.effective,
        plan,
      });
      continue;
    }
    const text =
      to !== "lead"
        ? what
        : st.autonomy.effective >= 3 && st.planned + st.proposals > 0
          ? `${what}. Its last plan pass found nothing to queue, and nothing has changed since: give it a goal or milestone (radar stream set ${st.name} --goal "…" --milestone "…"), file what should run, or hold it`
          : st.stream
            ? `${what}. Plan its next batch into todo (blockers where order matters), or hold it (radar stream hold ${st.name} --why "…"). If it only runs work that arrives on its own (review requests, say), mark it on demand instead (radar stream set ${st.name} --on-demand): a hold would stop that work too`
            : `${what}. Plan the next batch into todo (blockers where order matters), or leave the workers idle`;
    record("stream_starved", to, text, { stream: st.name, key: st.key, idle_since: st.idleSince, level: st.autonomy.effective });
    if (to === "inbox")
      ask(
        `drive-starved:${st.name}`,
        `${what}. Should Radar plan its next batch?`,
        "Its autonomy is 1 (ask): Radar plans when you say so, and each batch it queues waits here for your yes.",
        [{ choice: "Yes: have Radar plan the next batch" }, { choice: "No: leave it idle" }],
        0,
      );
  }

  // Dead chains: a blocker that isn't moving, with todo tickets behind it.
  const candidates = stuckBlockers(db);
  for (const b of candidates) {
    if (b.status === "done" || b.status === "cancelled") continue;
    // A PR Radar doesn't follow (shepherding off) is silent: its ticket holding others up isn't news.
    if (prs.exists(db, { ticket: b.id, shepherd: 0 })) continue;
    const since = enteredStatusAt(db, b.id, b.status) ?? b.created_at;
    const asked = oldestPersonAsk(db, b.id);
    let state: string | null = null;
    let from = since;
    if (b.status === "backlog" && now - since >= STARVED_MS) state = "in backlog";
    else if (asked && now - asked.created_at >= PERSON_WAIT_MS) {
      state = `waiting on the person's answer (${asked.id})`;
      from = asked.created_at;
    } else if (b.status === "review" && b.assignee !== "lead" && now - since >= PERSON_WAIT_MS) state = "waiting on the person in review";
    if (!state) continue;
    const down = todoDownstream(db, b.id);
    if (!down.length) continue;
    // Its stream: where most of what it holds up is; routed by that stream's level.
    const count = new Map<string, number>();
    for (const id of down) {
      const s = open.find((t) => t.id === id)?.s ?? GENERAL;
      count.set(s, (count.get(s) ?? 0) + 1);
    }
    const stream = [...count.entries()].sort((a, z) => z[1] - a[1])[0]?.[0] ?? GENERAL;
    const st = byName.get(stream);
    if (st && st.hold.held_since !== null) continue; // a held stream waits on purpose
    const key = JSON.stringify({ state, from, n: down.length });
    const last = lastOf(db, "chain_dead", "blocker", b.id);
    if (last && (last.p.key === key || now - last.at < REPEAT_MS)) continue;
    const to = routeOf(st?.autonomy.effective ?? 2);
    const where = stream === GENERAL ? "" : ` in stream ${stream}`;
    const what = `${plural(down.length, "todo ticket")}${where} ${down.length === 1 ? "is" : "are"} blocked by ${b.id} ${quote(b.title)}, which has been ${state} for ${dur(now - from)}`;
    const text =
      to === "lead"
        ? `${what}. If it can run now, queue it (radar status ${b.id} todo); if the work waits on purpose, hold the stream instead of a gate (radar stream hold <name> --why "…") and cancel ${b.id}`
        : what;
    record("chain_dead", to, text, { blocker: b.id, stream, key, count: down.length, level: st?.autonomy.effective ?? 2 });
    if (to === "inbox")
      ask(
        `drive-queue:${b.id}`,
        `${what}. Queue ${b.id} now?`,
        "The tickets behind it can't start until it's done.",
        b.status === "backlog" ? [{ choice: `Yes: queue ${b.id}` }, { choice: "No: leave it" }] : [],
        b.status === "backlog" ? 0 : null,
      );
  }

  // Planned work the lead parked: in backlog, no blocker, no reason, for over a day.
  const parked = new Map<string, Open[]>();
  for (const t of open) {
    if (
      t.status !== "backlog" ||
      t.type === "epic" ||
      !isLead(t.created_by) ||
      t.backlog_why ||
      t.last_error ||
      t.labels.includes("proposed")
    )
      continue;
    if (hasOpenBlocker(db, t.id)) continue;
    const since = enteredBacklogAt(db, t.id) ?? 0;
    if (now - since < PARKED_MS) continue;
    if (parkedPlannedSince(db, t.id, since)) continue;
    const s = t.s ?? GENERAL;
    parked.set(s, [...(parked.get(s) ?? []), t]);
  }
  for (const [stream, ts] of parked) {
    const st = byName.get(stream);
    // The lead's own filing: news to the lead at any level it plans at (1 and up); at 0, a line on the page.
    const to: Route = (st?.autonomy.effective ?? 2) <= 0 ? "page" : "lead";
    const where = stream === GENERAL ? "" : ` in stream ${stream}`;
    const what = `parked planned work${where}: ${plural(ts.length, "ticket")} you filed ${ts.length === 1 ? "sits" : "sit"} in backlog with no blocker and no reason, for over a day: ${ts
      .slice(0, 5)
      .map((t) => `${t.id} ${quote(t.title, 50)}`)
      .join(", ")}${ts.length > 5 ? ", …" : ""}`;
    const text =
      to === "lead"
        ? `${what}. Planned work goes in todo (radar status <id> todo); one that waits on something says what (radar status <id> backlog --why "…"); the rest, cancel`
        : what;
    record("parked_planned", to, text, { stream, tickets: ts.map((t) => t.id), level: st?.autonomy.effective ?? 2 });
  }

  // Holds past their date: heard once per hold.
  for (const st of states) {
    const h = st.hold;
    if (h.held_since === null || !holdOverdue(h, now)) continue;
    if (holdOverdueNoted(db, st.name, h.held_since)) continue;
    // General's hold is lifted by command only (its answer can't act on it): its news goes to the lead at level 1 too.
    const to = st.stream ? routeOf(st.autonomy.effective) : st.autonomy.effective <= 0 ? "page" : "lead";
    const label = st.stream ? `stream ${st.name}` : "General";
    const what = `${label} is ${holdText(h)}: ${h.held_until ? `past its --until (${local(h.held_until)})` : `over a week with no --until`}`;
    const text = to === "lead" ? `${what}. Resume it (radar stream resume ${st.name}), or hold it again with a new --until and why` : what;
    record("stream_hold_overdue", to, text, { stream: st.name, since: h.held_since, until: h.held_until, level: st.autonomy.effective });
    if (to === "inbox")
      ask(
        `drive-resume:${st.name}`,
        `${what}. Resume it?`,
        "A held stream starts nothing.",
        [{ choice: `Yes: resume ${st.name}` }, { choice: "No: keep it held" }],
        null,
      );
  }

  // Level 1: the batch the lead queued in each stream waits for the person's yes, one ask per stream at a time.
  for (const st of states) {
    if (st.autonomy.effective !== 1 || st.hold.held_since !== null) continue;
    const ref = `stream-batch:${st.name}`;
    if (openAsk(db, ref)) continue;
    const waiting = open
      .filter((t) => t.status === "todo" && (t.s ?? GENERAL) === st.name)
      .flatMap((t) => {
        const q = queuedBy(db, t.id);
        if (!q || !isLead(q.actor) || approved(db, t.id, q.seq)) return [];
        if (batchDeclinedSince(db, t.id, q.seq)) return [];
        return [t];
      });
    if (!waiting.length) continue;
    const label = st.stream ? `stream ${st.name}` : "General";
    createAsk(db, "conductor", {
      question: `Radar queued ${plural(waiting.length, "ticket")} in ${label}: ${waiting
        .slice(0, 8)
        .map((t) => `${t.id} ${quote(t.title, 50)}`)
        .join("; ")}${waiting.length > 8 ? "; …" : ""}. Start ${waiting.length === 1 ? "it" : "them"}?`,
      why: `${label}'s autonomy is 1 (ask): what the lead queues there starts once you say yes.`,
      options: [{ choice: "Yes: start them" }, { choice: "No: leave them for Radar to rework" }],
      recommend: null,
      context: [`${ref}|${waiting.map((t) => t.id).join(",")}`],
    });
  }
  return out;
}
