// Workstreams: named groups of work with workers and checkouts set aside for them (docs/plans/insights.md).
//
// A stream has:
//   name, title
//   match       which tickets are in it, by any of: epics (and everything under them), base branches (a trunk), repos,
//               title regexes. A `stream:<name>` or `lane:<name>` label always matches.
//   reserve     workers only its tickets may use; they sit idle when it has nothing ready, unless it lends
//   checkouts   {repo: n}: checkouts in a repo only its tickets may lease
//   lend        when it has nothing ready, its idle reserve (workers and checkouts) may run other work; a borrowed
//               worker finishes its run, and the reserve comes back when it ends
//   cap         the most workers it may use at once, on every machine, reserve included (null: no cap)
//   priority    when streams compete for General's workers, the higher starts first; and the first match wins in it
//   land        pr | local: how its tickets land unless the ticket or its epic says
//   default_base   the branch a ticket filed into it with no base of its own starts from (null: the repo's); applied
//               once, when the ticket is filed or joins it by hand before it starts (ticketDefaults, src/tasks/tickets.ts)
//   on_demand   it runs work as it arrives (review requests, say) and has none of its own to plan: never starved, never
//               planned (src/tasks/drive.ts)
//   land_by     lead | person: who takes its local work once the review passes (null: the repo's)
//   goal, milestone, done_when   what it's for, the next checkable step, and how anyone can tell that step is met
//               (docs/plans/driving.md); shown in the lead's briefing, and a milestone not met is a reason to be working
//   autonomy, autonomy_max, pinned   how far Radar drives its work without asking (src/tasks/autonomy.ts)
//   held_why, held_since, held_until, held_all, held_by   a hold: the stream starts no new work until it's resumed
//                                       (held_all: nothing at all, rounds on its open PRs included)
//
// General is everything that matches no stream: maxWorkers minus the reserves, and in each repo the checkouts no
// stream reserves. Reserves and General are this machine's workers; a worker machine's (its max_workers) take any
// ticket it can run, whatever its stream, up to the stream's cap. Which stream a ticket is in is resolved when it's
// read (streamOf), never stored; a ticket's own `stream` column is only an explicit choice.
//
// This module reads the repos table through the data layer, not repos.ts: repos.ts imports the pool, which imports
// this.
import { type Db, event, tx } from "../data/db.ts";
import {
  busyStreamTickets,
  openRepoStreamTickets,
  openStreamTickets,
  parentStreamRefOf,
  prBranchesOf,
  repoPoolSize,
  repoPoolSizes,
  streamRefOf,
} from "../data/queries/streams.ts";
import * as streamsTable from "../data/tables/streams.ts";
import * as tickets from "../data/tables/tickets.ts";
import { nowMs } from "../lib/time.ts";

export type StreamMatch = { epics?: string[]; bases?: string[]; repos?: string[]; titles?: string[] };
export type Stream = {
  name: string;
  title: string;
  match: StreamMatch;
  reserve: number;
  checkouts: Record<string, number>;
  lend: boolean;
  cap: number | null;
  priority: number;
  land: "pr" | "local" | null;
  land_by: "lead" | "person" | null;
  /** The branch a ticket filed into it without a base of its own starts from; null: the repo's. */
  default_base: string | null;
  /** It runs work as it arrives and has nothing of its own to plan: never reported starved, never planned. */
  on_demand: boolean;
  goal: string;
  milestone: string;
  done_when: string;
  /** 0-4 (src/tasks/autonomy.ts); null: the default (config autonomy). */
  autonomy: number | null;
  /** The person's ceiling; null: config autonomyMax. */
  autonomy_max: number | null;
  /** The person set the level: the lead may lower it, not raise it. */
  pinned: boolean;
  /** Held: it starts nothing until resumed. Null: not held. */
  held_why: string | null;
  held_since: number | null;
  held_until: number | null;
  /** The hold stops everything, rounds on open PRs included; false: new work only. */
  held_all: boolean;
  /** Who held it (an actor). */
  held_by: string | null;
  created_at: number;
  updated_at: number;
};
/** What `stream set` changes. Autonomy and holds have their own calls, with their own rules (src/tasks/autonomy.ts). */
export type StreamInput = Partial<
  Omit<
    Stream,
    "created_at" | "updated_at" | "autonomy" | "autonomy_max" | "pinned" | "held_why" | "held_since" | "held_until" | "held_all" | "held_by"
  >
>;

export class StreamError extends Error {
  override name = "StreamError";
}

/** The name General goes by where a name is needed (it's never a row). */
export const GENERAL = "general";

const fromRow = (r: streamsTable.StreamRow): Stream => ({
  name: r.name,
  title: r.title,
  match: r.match,
  reserve: r.reserve,
  checkouts: r.checkouts,
  lend: Boolean(r.lend),
  cap: r.cap,
  priority: r.priority,
  land: r.land === "pr" || r.land === "local" ? r.land : null,
  land_by: r.land_by === "lead" || r.land_by === "person" ? r.land_by : null,
  default_base: r.default_base ?? null,
  on_demand: Boolean(r.on_demand),
  goal: r.goal ?? "",
  milestone: r.milestone ?? "",
  done_when: r.done_when ?? "",
  autonomy: r.autonomy ?? null,
  autonomy_max: r.autonomy_max ?? null,
  pinned: Boolean(r.pinned),
  held_why: r.held_why ?? null,
  held_since: r.held_since ?? null,
  held_until: r.held_until ?? null,
  held_all: Boolean(r.held_all),
  held_by: r.held_by ?? null,
  created_at: r.created_at,
  updated_at: r.updated_at,
});

/** Every stream, highest priority first (then by name): the order a match is looked for in. */
export function listStreams(db: Db): Stream[] {
  return streamsTable
    .list(
      db,
      {},
      {
        order: [
          ["priority", "desc"],
          ["name", "asc"],
        ],
      },
    )
    .map(fromRow);
}

export function getStream(db: Db, name: string): Stream | null {
  const r = streamsTable.get(db, name);
  return r ? fromRow(r) : null;
}

/** `parent`: for a ticket not filed yet, the epic it will go under (a filed one's is read from its relations). */
export type StreamTicket = {
  id: string;
  title: string;
  labels?: string[];
  base?: string | null;
  repo?: string | null;
  stream?: string | null;
  parent?: string | null;
};

/** The stream a ticket is in, and what put it there; `stream` null is General. First match wins:
 *  1. the ticket's own `stream`;
 *  2. the PR it's the ticket of: the PR's head or base branch, matched against streams' bases;
 *  3. the nearest epic above it (parent_of): the epic's own stream, its label, or a stream naming it;
 *  4. a `stream:<name>` (or `lane:<name>`) label, then a stream's title regex;
 *  5. its base branch;
 *  6. its repo;
 *  7. General.
 *  The same order landing() uses. */
export function streamOf(db: Db, t: StreamTicket, streams: Stream[] = listStreams(db)): { stream: string | null; from: string } {
  if (!streams.length) return { stream: null, from: "no streams" };
  const named = (n: string | null | undefined) => (n ? streams.find((s) => s.name === n) : undefined);
  const own = named(t.stream);
  if (own) return { stream: own.name, from: `ticket ${t.id}` };
  const prs = prBranchesOf(db, t.id);
  for (const p of prs)
    for (const s of streams)
      if (s.match.bases?.some((b) => b === p.head_ref || b === p.base_ref)) return { stream: s.name, from: `PR ${p.key}` };
  // An epic in a stream's epics takes the stream itself, before what's above it.
  const byEpic = (id: string) => streams.find((s) => s.match.epics?.includes(id));
  const self = byEpic(t.id);
  if (self) return { stream: self.name, from: `epic ${t.id}` };
  let id = t.id;
  for (let i = 0; i < 8; i++) {
    const up = i === 0 && t.parent ? streamRefOf(db, t.parent) : parentStreamRefOf(db, id);
    if (!up) break;
    const s = named(up.stream) ?? byLabel(streams, up.labels) ?? byEpic(up.id);
    if (s) return { stream: s.name, from: `epic ${up.id}` };
    id = up.id;
  }
  const label = byLabel(streams, t.labels ?? []);
  if (label) return { stream: label.name, from: `label stream:${label.name}` };
  for (const s of streams)
    if (s.match.titles?.some((re) => safeRegex(re)?.test(t.title))) return { stream: s.name, from: `${s.name}'s title match` };
  if (t.base) for (const s of streams) if (s.match.bases?.includes(t.base)) return { stream: s.name, from: `base ${t.base}` };
  if (t.repo) for (const s of streams) if (s.match.repos?.includes(t.repo)) return { stream: s.name, from: `repo ${t.repo}` };
  return { stream: null, from: "matches no stream" };
}

function byLabel(streams: Stream[], labels: string[]): Stream | undefined {
  for (const l of labels) {
    const m = /^(?:stream|lane):(.+)$/.exec(l);
    const s = m ? streams.find((x) => x.name === m[1]) : undefined;
    if (s) return s;
  }
  return undefined;
}

function safeRegex(re: string): RegExp | null {
  try {
    return new RegExp(re, "i");
  } catch {
    return null;
  }
}

/** The checkouts each group may have in a repo: each stream's reservation there, and General (null) the rest. */
export function checkoutShares(db: Db, repo: string, poolSize?: number, streams: Stream[] = listStreams(db)): Map<string | null, number> {
  const pool = poolSize ?? repoPoolSize(db, repo) ?? 0;
  const shares = new Map<string | null, number>();
  let reserved = 0;
  for (const s of streams) {
    const n = s.checkouts[repo] ?? 0;
    if (n > 0) {
      shares.set(s.name, n);
      reserved += n;
    }
  }
  shares.set(null, Math.max(0, pool - reserved));
  return shares;
}

/** One conductor tick's view of the streams: who's running, what's ready, and so which worker and which checkouts a
 *  ticket may take. Built once per tick; `took` records each start so the next ticket sees it.
 *
 *  A ticket in stream S may start on
 *    - one of S's reserved workers, while S runs fewer than its reserve; or
 *    - one of General's, while S is under its cap and General has one free.
 *  General has maxWorkers minus the reserves, plus the idle reserve of a stream that lends and has nothing ready. A
 *  worker past a stream's reserve is General's. All of that is this machine's workers (maxWorkers); a worker machine's
 *  are its own, and only a stream's cap reaches them. */
export class StreamRoom {
  readonly streams: Stream[];
  /** Workers each stream (null: General) has running anywhere, for its cap. */
  private readonly running = new Map<string | null, number>();
  /** The ones on this machine: reserves and General share out this machine's workers (maxWorkers) only. */
  private readonly here = new Map<string | null, number>();
  private readonly ready = new Set<string | null>();
  private generalUsed = 0;
  private generalSize: number;
  private readonly of = new Map<string, string | null>();
  private readonly skipped = new Map<string, string>();
  private readonly db: Db;
  /** Workers each stream (null: General) has running here, and how many of General's are in use. */
  get usage(): { here: ReadonlyMap<string | null, number>; generalUsed: number; generalSize: number } {
    return { here: this.here, generalUsed: this.generalUsed, generalSize: this.generalSize };
  }

  /** `away`: running tickets on worker machines. They count toward a stream's cap, never its reserve or General's:
   *  a worker machine's workers are its own (its max_workers), open to any ticket it can run. */
  constructor(
    db: Db,
    maxWorkers: number,
    ready: StreamTicket[],
    streams: Stream[] = listStreams(db),
    away: Set<string> = new Set(),
    o: { skip?: (stream: string | null, t: StreamTicket) => string | null } = {},
  ) {
    this.db = db;
    this.streams = streams;
    for (const t of busyStreamTickets(db)) {
      const s = this.streamOf(t);
      this.running.set(s, (this.running.get(s) ?? 0) + 1);
      if (!away.has(t.id)) this.here.set(s, (this.here.get(s) ?? 0) + 1);
    }
    // A ticket its stream may not start (held, or waiting on the person's yes) doesn't count as ready, so a held stream
    // that lends lends its idle reserve.
    for (const t of ready) {
      const s = this.streamOf(t);
      const why = o.skip?.(s, t) ?? null;
      if (why) this.skipped.set(t.id, why);
      else this.ready.add(s);
    }
    this.generalSize = maxWorkers - streams.filter((s) => !this.lending(s)).reduce((n, s) => n + s.reserve, 0);
    this.generalUsed = this.here.get(null) ?? 0;
    for (const s of streams) this.generalUsed += Math.max(0, (this.here.get(s.name) ?? 0) - s.reserve);
  }

  streamOf(t: StreamTicket): string | null {
    if (!this.of.has(t.id)) this.of.set(t.id, streamOf(this.db, t, this.streams).stream);
    return this.of.get(t.id) as string | null;
  }

  /** Why a ready ticket may not start this tick (its stream is held, or waits on the person), or null. */
  skip(t: StreamTicket): string | null {
    return this.skipped.get(t.id) ?? null;
  }

  /** A stream lends this tick: it says it may, and it has nothing ready. */
  lending(s: Stream): boolean {
    return s.lend && !this.ready.has(s.name);
  }

  private get(name: string | null): Stream | undefined {
    return name ? this.streams.find((s) => s.name === name) : undefined;
  }

  /** Why a ticket in `stream` may start nowhere, on any machine: its stream is at its cap. Or null. */
  capped(stream: string | null): string | null {
    const s = this.get(stream);
    return s && s.cap !== null && (this.running.get(stream) ?? 0) >= s.cap ? `stream ${s.name} is at its cap (${s.cap} running)` : null;
  }

  /** Whether a ticket in `stream` may take one of this machine's workers now, and whose: its stream's reserve or
   *  General's. A worker machine's workers aren't shared out here (see `away`). */
  worker(stream: string | null): { via: "reserve" | "general" } | { why: string } {
    const s = this.get(stream);
    const n = this.here.get(stream) ?? 0;
    if (s && n < s.reserve) return { via: "reserve" };
    const capped = this.capped(stream);
    if (capped) return { why: capped };
    if (this.generalUsed < this.generalSize) return { via: "general" };
    const held = this.streams
      .filter((x) => x.reserve && !this.lending(x))
      .map((x) => `${x.name} ${x.reserve}`)
      .join(", ");
    return s
      ? { why: `stream ${s.name}'s ${s.reserve} reserved worker(s) are busy and General's are too (reserved: ${held})` }
      : { why: held ? `General's workers are busy; the rest are reserved for streams (${held})` : "this machine's workers are all busy" };
  }

  /** Records a start: on this machine `via` as worker() said, or on a worker machine (null). */
  took(stream: string | null, via: "reserve" | "general" | null): void {
    this.running.set(stream, (this.running.get(stream) ?? 0) + 1);
    if (!via) return;
    this.here.set(stream, (this.here.get(stream) ?? 0) + 1);
    if (via === "general") this.generalUsed++;
  }

  /** The checkout groups a ticket in `stream` may lease from in `repo`, in order: its stream's reserve there, General's,
   *  then any lending stream's. */
  groups(stream: string | null, repo: string): (string | null)[] {
    const out: (string | null)[] = [];
    const s = this.get(stream);
    if (s && (s.checkouts[repo] ?? 0) > 0) out.push(s.name);
    out.push(null);
    for (const x of this.streams) if (x.name !== stream && (x.checkouts[repo] ?? 0) > 0 && this.lending(x)) out.push(x.name);
    return out;
  }

  /** Ready tickets in start order: the order they came in, except that a higher-priority stream's go first. */
  order<T extends StreamTicket>(ready: T[]): T[] {
    const prio = (t: T) => this.get(this.streamOf(t))?.priority ?? 0;
    return ready
      .map((t, i) => ({ t, i }))
      .sort((a, b) => prio(b.t) - prio(a.t) || a.i - b.i)
      .map((x) => x.t);
  }
}

export type StreamCount = { open: number; running: number; ready: number };

/** Open, running and ready tickets per stream (null: General). `ready` is the ids readyTickets gave. */
export function streamCounts(db: Db, ready: Set<string>, streams: Stream[] = listStreams(db)): Map<string | null, StreamCount> {
  const open = openStreamTickets(db);
  const count = new Map<string | null, StreamCount>();
  for (const t of open) {
    const s = streamOf(db, t, streams).stream;
    const n = count.get(s) ?? { open: 0, running: 0, ready: 0 };
    n.open++;
    if (t.status === "in_progress" && t.claimed_by) n.running++;
    if (ready.has(t.id)) n.ready++;
    count.set(s, n);
  }
  return count;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
/** A branch name as git takes one: no spaces, no `..`, nothing git reserves. */
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[^\s~^:?*[\\]+(?<![./])$/;

/** Every rule a set of streams must keep, given the worker cap and the repos' pool sizes. Throws the first broken. */
export function checkStreams(db: Db, streams: Stream[], maxWorkers: number, pools?: Map<string, number>): void {
  const pool = pools ?? new Map(repoPoolSizes(db).map((r) => [r.name, r.pool_size]));
  for (const s of streams) {
    if (!NAME.test(s.name) || s.name === GENERAL)
      throw new StreamError(`stream ${s.name}: a name is a-z, 0-9 and - (max 24), and not "${GENERAL}"`);
    if (!Number.isInteger(s.reserve) || s.reserve < 0) throw new StreamError(`stream ${s.name}: reserve is a number of workers, 0 or more`);
    if (s.cap !== null && (!Number.isInteger(s.cap) || s.cap < 1))
      throw new StreamError(`stream ${s.name}: cap is a number of workers, 1 or more (empty: no cap)`);
    if (s.cap !== null && s.cap < s.reserve)
      throw new StreamError(`stream ${s.name}: its cap (${s.cap}) is below its reserve (${s.reserve}): the cap counts the reserve`);
    if (!Number.isInteger(s.priority)) throw new StreamError(`stream ${s.name}: priority is a whole number`);
    if (s.land !== null && s.land !== "pr" && s.land !== "local")
      throw new StreamError(`stream ${s.name}: land is pr or local (empty: the repo's)`);
    if (s.land_by !== null && s.land_by !== "lead" && s.land_by !== "person")
      throw new StreamError(`stream ${s.name}: land_by is lead or person (empty: the repo's)`);
    if (s.default_base !== null && !BRANCH.test(s.default_base))
      throw new StreamError(`stream ${s.name}: its default base is a branch name, such as radar/ui--trunk (empty: the repo's)`);
    for (const [repo, n] of Object.entries(s.checkouts)) {
      if (!pool.has(repo)) throw new StreamError(`stream ${s.name}: no repo ${repo} (radar repo list)`);
      if (!Number.isInteger(n) || n < 1)
        throw new StreamError(`stream ${s.name}: checkouts in ${repo} is 1 or more (leave it out for none)`);
    }
    for (const k of Object.keys(s.match))
      if (!["epics", "bases", "repos", "titles"].includes(k))
        throw new StreamError(`stream ${s.name}: match has epics, bases, repos and titles, not ${k}`);
    for (const k of ["epics", "bases", "repos", "titles"] as const) {
      const v = s.match[k];
      if (v !== undefined && (!Array.isArray(v) || !v.every((x) => typeof x === "string" && x)))
        throw new StreamError(`stream ${s.name}: match.${k} is a list of strings`);
    }
    for (const re of s.match.titles ?? []) if (!safeRegex(re)) throw new StreamError(`stream ${s.name}: ${re} isn't a valid regex`);
    for (const k of ["goal", "milestone", "done_when"] as const)
      if (typeof s[k] !== "string" || s[k].length > 300 || s[k].includes("\n"))
        throw new StreamError(`stream ${s.name}: ${k} is one line (at most 300 characters)`);
  }
  const reserved = streams.reduce((n, s) => n + s.reserve, 0);
  if (reserved > maxWorkers - 1)
    throw new StreamError(
      `the streams reserve ${reserved} of ${maxWorkers} workers: leave General at least one (fewer reserved, or a higher maxWorkers)`,
    );
  for (const [repo, size] of pool) {
    const held = streams.reduce((n, s) => n + (s.checkouts[repo] ?? 0), 0);
    if (held > size - 1)
      throw new StreamError(
        `the streams reserve ${held} of ${repo}'s ${size} checkouts: leave General at least one (fewer reserved, or a bigger pool: radar repo set ${repo} --pool N)`,
      );
  }
}

/** What's legal but won't do what it looks like: a stream that reserves workers for repo work, with no checkouts
 *  reserved in those repos (a full pool still blocks it: "hollow"); and a stream with a trunk (it matches a base, or
 *  lands locally) but no default base, so a ticket filed into it without --base starts from the repo's base. */
export function streamWarnings(db: Db, s: Stream, streams: Stream[] = listStreams(db)): string[] {
  const out: string[] = [];
  if (s.reserve) {
    const repos = new Set(s.match.repos ?? []);
    const open = openRepoStreamTickets(db);
    for (const t of open) if (streamOf(db, t, streams).stream === s.name && t.repo) repos.add(t.repo);
    const hollow = [...repos].filter((r) => !((s.checkouts[r] ?? 0) > 0)).sort();
    if (hollow.length)
      out.push(
        `${s.name} reserves ${s.reserve} worker(s) but no checkouts in ${hollow.join(", ")}: when ${hollow.length > 1 ? "those pools are" : "that pool is"} full, its tickets there still wait (--checkouts ${hollow.map((r) => `${r}=1`).join(",")})`,
      );
  }
  if (!s.default_base && (s.match.bases?.length || s.land === "local"))
    out.push(
      `${s.name} ${s.match.bases?.length ? `matches base ${s.match.bases.join(", ")}` : "lands locally"} but has no default base: a ticket filed into it without --base (by --stream, its epic, a plan pass, a follow-up) starts from its repo's base (--default-base ${s.match.bases?.[0] ?? "<trunk>"})`,
    );
  return out;
}

function normalise(name: string, i: StreamInput, base?: Stream): Stream {
  const now = nowMs();
  return {
    name,
    title: i.title ?? base?.title ?? "",
    match: i.match ?? base?.match ?? {},
    reserve: i.reserve ?? base?.reserve ?? 0,
    checkouts: i.checkouts ?? base?.checkouts ?? {},
    lend: i.lend ?? base?.lend ?? false,
    cap: i.cap === undefined ? (base?.cap ?? null) : i.cap,
    priority: i.priority ?? base?.priority ?? 0,
    land: i.land === undefined ? (base?.land ?? null) : i.land,
    land_by: i.land_by === undefined ? (base?.land_by ?? null) : i.land_by,
    default_base: i.default_base === undefined ? (base?.default_base ?? null) : i.default_base,
    on_demand: i.on_demand ?? base?.on_demand ?? false,
    goal: i.goal ?? base?.goal ?? "",
    milestone: i.milestone ?? base?.milestone ?? "",
    done_when: i.done_when ?? base?.done_when ?? "",
    autonomy: base?.autonomy ?? null,
    autonomy_max: base?.autonomy_max ?? null,
    pinned: base?.pinned ?? false,
    held_why: base?.held_why ?? null,
    held_since: base?.held_since ?? null,
    held_until: base?.held_until ?? null,
    held_all: base?.held_all ?? false,
    held_by: base?.held_by ?? null,
    created_at: base?.created_at ?? now,
    updated_at: now,
  };
}

function write(db: Db, s: Stream): void {
  streamsTable.upsert(db, { ...s, lend: s.lend ? 1 : 0, on_demand: s.on_demand ? 1 : 0 });
}

export function createStream(
  db: Db,
  actor: string,
  maxWorkers: number,
  name: string,
  input: StreamInput,
): { stream: Stream; warnings: string[] } {
  if (getStream(db, name)) throw new StreamError(`there's already a stream ${name} (radar stream set ${name} …)`);
  const s = normalise(name, input);
  return tx(db, () => {
    checkStreams(db, [...listStreams(db), s], maxWorkers);
    write(db, s);
    event(db, actor, "stream_created", null, { ...s });
    return { stream: s, warnings: streamWarnings(db, s) };
  });
}

export function patchStream(
  db: Db,
  actor: string,
  maxWorkers: number,
  name: string,
  input: StreamInput,
): { stream: Stream; warnings: string[] } {
  const was = getStream(db, name);
  if (!was) throw new StreamError(`no stream ${name} (radar stream)`);
  const s = normalise(name, input, was);
  return tx(db, () => {
    checkStreams(db, [...listStreams(db).filter((x) => x.name !== name), s], maxWorkers);
    write(db, s);
    event(db, actor, "stream_changed", null, { name, ...input });
    return { stream: s, warnings: streamWarnings(db, s) };
  });
}

/** Removes a stream: its tickets go back to General (or another stream that matches them), and its checkouts become
 *  General's as they free up. */
export function deleteStream(db: Db, actor: string, name: string): Stream {
  const s = getStream(db, name);
  if (!s) throw new StreamError(`no stream ${name} (radar stream)`);
  tx(db, () => {
    streamsTable.remove(db, name);
    tickets.patchWhere(db, { stream: name }, { stream: null });
    event(db, actor, "stream_deleted", null, { name });
  });
  return s;
}
