// The usage ledger: where a run's tokens and time went. Three tables:
//   run_context   the compiled starting context of each run, one row per section (soul, role, rules, memory, …)
//   requests      one row per model request (from what the harness reports: its adapter's `ledger`, src/harness/telemetry.ts)
//   tool_runs     one row per tool call
// Numbers only: prompts, arguments and output stay in the harness's own transcript.
//
// Every row is stamped with its tags when it's written (usageTags, their one writer), not joined later: each row keeps
// the truth of its moment, and every filter is a plain indexed WHERE. A new dimension is a column and a line in
// usageTags. `usage` (one row per run, with its cost) is separate: holds and spending caps read it.
import { type Db, tx } from "../data/db.ts";
import {
  claimEpochAt,
  epicOf,
  lastRequestSeq,
  ledgerSources,
  prOfTicket,
  type RunTotals,
  runContextSections,
  runPlace,
  sessionContextSections,
  sessionRequestStarts,
  tagTicket,
  usageWithoutLedger,
} from "../data/queries/ledger.ts";
import type { Grain } from "../data/tables/requests.ts";
import * as requests from "../data/tables/requests.ts";
import * as runContext from "../data/tables/run-context.ts";
import * as toolRuns from "../data/tables/tool-runs.ts";
import type { Ledger, LedgerRequest, LedgerTool } from "../harness/harness.ts";
import { accountOf, parseRoute, type Route, routeText } from "../harness/routes.ts";
import { nowMs } from "../lib/time.ts";
import { allStages, defaultRole, STAGE, stageDef, stageOf } from "../tasks/stages.ts";
import { streamOf } from "../tasks/streams.ts";
import { CAT_COL, CATEGORIES, categorize, type RadarPart, radarPart, splitOutput } from "./categories.ts";

/** What every ledger row is tagged with. A field Radar can't pin is null, never a stand-in: Insights and `radar usage`
 *  show it as Unattributed. */
export type Tags = {
  epic: string | null;
  stream: string | null;
  repo: string | null;
  role: string | null;
  config: string | null;
  connection: string | null;
  model: string | null;
  effort: string | null;
  machine: string | null;
  pr: string | null;
  /** run (a first run or a retry), round (a run on a PR's findings), stepback, gate (the review's reviewers and
   *  verifiers), lead (Radar's own session), or oneshot (anything else run once, with no ticket: an inbox question to
   *  Radar is one, though it runs as the lead's role). */
  kind: string;
  /** The harness the run was on (its configuration's, else the one that ran it). Every request names one. */
  harness: string | null;
  /** The stage the run was (src/tasks/stages.ts), and the workflow (name@version) that chose its role, if one did. */
  stage: string | null;
  workflow: string | null;
};
export const TAG_COLS = [
  "epic",
  "stream",
  "repo",
  "role",
  "config",
  "connection",
  "model",
  "effort",
  "machine",
  "pr",
  "kind",
  "harness",
  "stage",
  "workflow",
] as const;

/** The one-shot stage a role runs when nothing chooses another (the gate's reviewer and verifier, a module's pass), for
 *  a usage row that names only its role. */
const oneshotStage = (role: string): string | null => allStages().find((x) => x.runs === "oneshot" && x.role === role)?.id ?? null;

/** The tags of a run of `ticket` under `epoch` (null for one with no ticket). `role`, `stage` and `route` are the run's
 *  own when it isn't the ticket's worker (the gate's reviewers, a one-shot); otherwise the workers row says. Its kind
 *  is its stage's (src/tasks/stages.ts `usage`): a one-shot's stage when it names one, else the ticket's. `lead`: this is
 *  Radar's own session (its fold and its starts), the only thing tagged kind `lead`; a one-shot run as the lead's role
 *  (an inbox question) is a one-shot. `harness`: the harness that ran it, when the route doesn't name one. */
export function usageTags(
  db: Db,
  ticket: string | null,
  epoch: number | null,
  o: {
    role?: string | null;
    stage?: string | null;
    workflow?: string | null;
    route?: Route | string | null;
    machine?: string | null;
    harness?: string | null;
    lead?: boolean;
  } = {},
): Tags {
  const t = ticket ? tagTicket(db, ticket) : undefined;
  const w = ticket && epoch != null ? runPlace(db, ticket, epoch) : undefined;
  // A route given (even null: a reviewer's own, unknown) is the run's; only a run that names none is its worker's.
  const routeIn = o.route !== undefined ? o.route : (w?.route ?? null);
  let route: Route | null = null;
  try {
    route = typeof routeIn === "string" ? parseRoute(routeIn) : routeIn;
  } catch {}
  // A ticket's worker runs the role the conductor chose for it (its workers row), else its stage's.
  const own = t ? stageOf(t) : null;
  const role = o.role || w?.role || t?.role || (own ? defaultRole(own, t?.repo ?? null) : null);
  const epic = t ? (epicOf(db, t.id) ?? null) : null;
  const pr = t ? (prOfTicket(db, t.id) ?? null) : null;
  const stream = t ? streamOf(db, t).stream : null;
  // A one-shot's stage: the one it names, else the one its role runs when nothing chooses another (a reviewer's).
  const named = o.stage ?? (o.role ? oneshotStage(o.role) : null);
  const oneshot = named ? stageDef(named) : null;
  const kind = o.lead
    ? "lead"
    : oneshot && oneshot.runs === "oneshot"
      ? oneshot.usage
      : !t
        ? "oneshot"
        : own === STAGE.stepback
          ? "stepback"
          : pr
            ? "round"
            : "run";
  return {
    epic,
    stream,
    repo: t?.repo ?? null,
    role,
    config: route ? routeText({ ...route, effort: null }) : null,
    connection: route ? accountOf(route) : null,
    model: route?.model ?? null,
    effort: route?.effort ?? null,
    machine: o.machine ?? w?.machine ?? (w ? "local" : null),
    pr,
    kind,
    harness: route?.harness ?? o.harness ?? null,
    stage: o.lead ? null : (named ?? w?.stage ?? own),
    workflow: o.workflow !== undefined ? o.workflow : named ? null : (w?.workflow ?? null),
  };
}

/** A run's starting context, by section (src/context/compile.ts). Empty sections aren't kept. Radar's own session has
 *  no ticket: its rows carry the session, so its requests can tell Radar's prompt from the harness's. */
export function recordContext(
  db: Db,
  ticket: string | null,
  epoch: number | null,
  sections: { name: string; tokens: number; items?: number }[],
  tags: Tags,
  at = nowMs(),
  session: string | null = null,
): void {
  for (const s of sections)
    if (s.tokens > 0)
      runContext.insert(db, { at, ticket, epoch, section: s.name, tokens: s.tokens, items: s.items ?? null, session, ...tagRow(tags) });
}

/** Radar's part of each compile of a run (or of Radar's session), oldest first: which sections it put where. */
function radarCompiles(
  db: Db,
  ticket: string | null,
  epoch: number | null,
  role: string | null,
  session: string,
): { at: number; part: RadarPart }[] {
  const rows = ticket ? runContextSections(db, ticket, epoch, role) : sessionContextSections(db, session);
  const byAt = new Map<number, { section: string; tokens: number }[]>();
  for (const r of rows) byAt.set(r.at, [...(byAt.get(r.at) ?? []), r]);
  return [...byAt.entries()].map(([at, s]) => ({ at, part: radarPart(s) }));
}

const CAT_COLS = CATEGORIES.map((k) => CAT_COL[k]);

/** Each request's categories (c_* summing to its context, o_* its output's split), from the fold's estimates and
 *  Radar's sections at the compile before it; nulls where the harness gave no estimate. */
function categoryRows(db: Db, ticket: string | null, epoch: number | null, l: Ledger, tags: Tags): (number | null)[][] {
  const compiles = radarCompiles(db, ticket, epoch, tags.role, l.session);
  const partAt = (at: number) => {
    let p: RadarPart | null = compiles[0]?.part ?? null;
    for (const c of compiles) if (c.at <= at) p = c.part;
    return p;
  };
  const cats = categorize(
    l.requests.map((r) => ({
      parentTool: r.parentTool,
      context: r.context ?? r.input + r.cacheRead + r.cacheWrite,
      compacted: r.compacted,
      est: r.est ?? null,
    })),
    (i) => partAt(l.requests[i]?.at ?? 0),
  );
  return l.requests.map((r, i) => {
    const c = cats[i];
    const out = r.gen ? splitOutput(r.output, r.gen) : null;
    return [...(c ? CATEGORIES.map((k) => c[k]) : CATEGORIES.map(() => null)), out ? out.reasoning : null, out ? out.calls : null];
  });
}

/** A Tags as ledger columns. */
const tagRow = (t: Tags) => Object.fromEntries(TAG_COLS.map((k) => [k, t[k]])) as Tags;

/** The harness a ledger's rows name: the run's (its tags), else the adapter that read it. */
function harnessOf(l: Ledger, tags: Tags): string {
  const h = tags.harness ?? l.harness ?? null;
  if (!h) throw new Error(`no harness for session ${l.session}: the ledger names every request's harness`);
  return h;
}

function inserts(db: Db, harness: string, grain: Grain) {
  const cols = TAG_COLS.filter((k) => k !== "model" && k !== "harness");
  return {
    req: (
      ticket: string | null,
      epoch: number | null,
      session: string,
      seq: number,
      r: LedgerRequest,
      cats: (number | null)[],
      tags: Tags,
    ) =>
      requests.insert(db, {
        at: r.at,
        ticket,
        epoch,
        session,
        seq,
        parent_tool: r.parentTool,
        ms: r.ms,
        ttft_ms: r.ttftMs,
        model: r.model,
        input: r.input,
        cache_read: r.cacheRead,
        cache_write: r.cacheWrite,
        output: r.output,
        context: r.context ?? r.input + r.cacheRead + r.cacheWrite,
        tools: r.tools,
        compacted: r.compacted ? 1 : 0,
        via: r.via ?? null,
        ...Object.fromEntries([...CAT_COLS, "o_reasoning", "o_calls"].map((c, i) => [c, cats[i]])),
        ...Object.fromEntries(cols.map((k) => [k, tags[k]])),
        harness,
        grain,
      }),
    tool: (ticket: string | null, epoch: number | null, session: string, seq: number | null, t: LedgerTool, tags: Tags) =>
      toolRuns.insert(db, {
        at: t.at,
        ticket,
        epoch,
        session,
        request_seq: seq,
        parent_tool: t.parentTool,
        tool: t.tool,
        program: t.program,
        ms: t.ms,
        ok: t.ok === null ? null : t.ok ? 1 : 0,
        arg_tokens: t.argTokens,
        result_tokens: t.resultTokens,
        skill: t.skill ?? null,
        ...tagRow(tags),
        harness,
      }),
  };
}

/** A run's requests and tool calls. A session already recorded (the same run folded twice) isn't counted again. A
 *  summary row standing in for the session (its run ended before its report came) gives way to the report. */
export function recordLedger(
  db: Db,
  ticket: string | null,
  epoch: number | null,
  l: Ledger,
  tags: Tags,
): { requests: number; tools: number } {
  if (requests.exists(db, { session: l.session, grain: ["request", "turn"] })) return { requests: 0, tools: 0 };
  const cats = categoryRows(db, ticket, epoch, l, tags);
  const ins = inserts(db, harnessOf(l, tags), l.grain ?? "request");
  tx(db, () => {
    if (l.requests.length) requests.removeWhere(db, { session: l.session, grain: "summary" });
    l.requests.forEach((r, i) => {
      ins.req(ticket, epoch, l.session, r.seq, r, cats[i] as (number | null)[], tags);
    });
    for (const t of l.tools) ins.tool(ticket, epoch, l.session, t.requestSeq, t, tags);
  });
  return { requests: l.requests.length, tools: l.tools.length };
}

/** A session that's still going (Radar's own conversation), folded again and again: adds the settled requests it hasn't
 *  recorded yet, and their tool calls. A request is known by its thread and its start (session, parent_tool, at), so a
 *  fold that sees it again skips it; new ones are numbered after the last recorded. Idempotent, and nothing is counted
 *  twice however often it runs. */
export function recordLedgerSince(
  db: Db,
  ticket: string | null,
  epoch: number | null,
  l: Ledger,
  tags: Tags,
): { requests: number; tools: number } {
  const known = new Map<string, number>();
  for (const r of sessionRequestStarts(db, l.session)) known.set(`${r.parent_tool ?? ""}|${r.at}`, r.seq);
  const fresh = l.requests.map((r, i) => ({ r, i })).filter(({ r }) => r.settled !== false && !known.has(`${r.parentTool ?? ""}|${r.at}`));
  if (!fresh.length) return { requests: 0, tools: 0 };
  const cats = categoryRows(db, ticket, epoch, l, tags);
  const ins = inserts(db, harnessOf(l, tags), l.grain ?? "request");
  let seq = n(lastRequestSeq(db, l.session));
  const seqOf = new Map<number, number>(); // the fold's seq → the recorded one
  let tools = 0;
  tx(db, () => {
    for (const { r, i } of fresh) {
      seqOf.set(r.seq, ++seq);
      ins.req(ticket, epoch, l.session, seq, r, cats[i] as (number | null)[], tags);
    }
    for (const t of l.tools)
      if (t.requestSeq != null && seqOf.has(t.requestSeq)) {
        ins.tool(ticket, epoch, l.session, seqOf.get(t.requestSeq) as number, t, tags);
        tools++;
      }
  });
  return { requests: fresh.length, tools };
}
const n = (v: number | null | undefined) => v ?? 0;

/** One run as a single ledger row, for a run nothing else put there (a harness with no per-request report, or one
 *  whose report couldn't be read): grain `summary`, its `usage` row's totals by class, its time and every tag, linked
 *  to the `usage` row (usage_id: its cost stays there). Kind stays the run's (run, round, gate, oneshot…), so every
 *  view counts it where it belongs. A run whose session already has requests, or that has a summary, isn't added
 *  again; nor one with no tokens. A run whose harness named no session is keyed `usage:<id>`. Returns whether it added. */
export function recordRunSummary(db: Db, u: RunTotals, o: { epoch?: number | null; tags?: Tags } = {}): boolean {
  if (u.input + u.output + u.cache_read + u.cache_write <= 0) return false;
  if (requests.exists(db, { usage_id: u.id })) return false;
  if (u.session && requests.exists(db, { session: u.session })) return false;
  const epoch = o.epoch !== undefined ? o.epoch : u.ticket ? (claimEpochAt(db, u.ticket, u.at) ?? null) : null;
  const stage = oneshotStage(u.role);
  const route = u.config ? `${u.config}${u.effort ? `@${u.effort}` : ""}` : stage || !u.ticket ? null : undefined;
  const tags = o.tags ?? usageTags(db, u.ticket, epoch, { role: u.role, stage, route, harness: u.harness });
  const cols = TAG_COLS.filter((k) => k !== "model" && k !== "harness");
  requests.insert(db, {
    at: u.at - (u.ms ?? 0),
    ticket: u.ticket,
    epoch,
    session: u.session ?? `usage:${u.id}`,
    seq: 1,
    parent_tool: null,
    ms: u.ms,
    ttft_ms: null,
    model: u.model ?? tags.model,
    input: u.input,
    cache_read: u.cache_read,
    cache_write: u.cache_write,
    output: u.output,
    context: 0,
    tools: 0,
    compacted: 0,
    ...Object.fromEntries(cols.map((k) => [k, tags[k]])),
    harness: u.harness,
    grain: "summary",
    usage_id: u.id,
  });
  return true;
}

/** Every run with tokens that has nothing in the ledger gets in: its harness's own report when `read` finds one (a
 *  harness whose report is kept by session id, Grok Build's), else its summary row (recordRunSummary). Idempotent; the
 *  conductor runs it with the lead's fold. Returns the runs added. */
export function catchUpSummaries(db: Db, read?: (u: RunTotals) => Ledger | null): number {
  let added = 0;
  for (const u of usageWithoutLedger(db))
    try {
      const l = u.session && read ? read(u) : null;
      if (l?.requests.length) {
        const epoch = u.ticket ? (claimEpochAt(db, u.ticket, u.at) ?? null) : null;
        const stage = oneshotStage(u.role);
        const route = u.config ? `${u.config}${u.effort ? `@${u.effort}` : ""}` : stage || !u.ticket ? null : undefined;
        recordLedger(
          db,
          u.ticket,
          epoch,
          { ...l, harness: l.harness ?? u.harness },
          usageTags(db, u.ticket, epoch, { role: u.role, stage, route, harness: u.harness }),
        );
        added++;
      } else if (recordRunSummary(db, u)) added++;
    } catch {}
  return added;
}

/** Where the ledger covers everything: from the later of the first run (every run reaches it from there, by its own
 *  requests or a summary row) and the first of Radar's sessions it can fold (their notes). Before it, one source's
 *  history would be set against part of another's, so views start there and say so. Null with nothing recorded. */
export function ledgerCoverage(db: Db): number | null {
  const { runs, lead } = ledgerSources(db);
  const known = [runs, lead].filter((x): x is number => x != null);
  return known.length ? Math.max(...known) : null;
}

/** A window's start, moved up to where the ledger covers everything when it reaches before it: the start to read from,
 *  and the coverage start when it moved (null when it didn't). */
export function coveredSince(db: Db, since: number): { since: number; coverage: number | null } {
  const from = ledgerCoverage(db);
  return from != null && since < from ? { since: from, coverage: from } : { since, coverage: null };
}

/** A compiled context's sections as ledger rows: the rules section carries how many rules it holds. */
export function contextRows(ctx: {
  sections: { name: string; tokens: number }[];
  rules: string[];
}): { name: string; tokens: number; items?: number }[] {
  return ctx.sections.map((s) => ({ name: s.name, tokens: s.tokens, ...(s.name === "rules" ? { items: ctx.rules.length } : {}) }));
}
