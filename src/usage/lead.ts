// Radar's own session in the usage ledger. Radar's session never ends and hands its transcript over the way a worker's
// run does, so the conductor folds Radar's conversations every few minutes, adding the requests settled since the last
// fold (recordLedgerSince: idempotent), tagged role and kind `lead`. Each conversation is in job_runs ('lead-session':
// its id, harness and configuration, written by recordLeadStart in src/lead/sessions.ts). Its harness's adapter reads
// it: `ledger()` folds it, and `sessionLog`, where there is one, says where its file is. A harness without a ledger
// isn't folded, and Insights says so. The same fold catches up every run with no ledger rows (catchUpSummaries) and
// stamps Radar's sessions that name no configuration (backfillLeadRoutes).
import { existsSync, statSync } from "node:fs";
import type { Db } from "../data/db.ts";
import {
  leadSessionNotes,
  leadSessionNotesAt,
  leadSessionsWithoutRoute,
  leadSpans,
  leadSwitches,
  setSessionRoute,
} from "../data/queries/ledger.ts";
import * as cursors from "../data/tables/cursors.ts";
import { ADAPTERS, adapterOf } from "../harness/registry.ts";
import { accountOf, parseRoute, type Route, routeText } from "../harness/routes.ts";
import { telemetryWritten } from "../harness/telemetry.ts";
import type { Config } from "../lib/config.ts";
import { nowMs } from "../lib/time.ts";
import { catchUpSummaries, recordLedgerSince, usageTags } from "./ledger.ts";

/** How often the conductor folds Radar's conversations. */
export const LEAD_FOLD_MS = 2 * 60_000;
/** A transcript untouched this long is between turns: its last request is settled. */
export const LEAD_IDLE_MS = 90_000;
/** Conversations older than this (last written) aren't read again. */
const LEAD_KEEP_MS = 14 * 86_400_000;

type SessionNote = { id: string; harness?: string; route?: string };

/** Radar's conversations to fold: each id once, with the harness and configuration it last started on. */
export function leadSessions(db: Db, since: number): SessionNote[] {
  const out = new Map<string, SessionNote>();
  for (const note of leadSessionNotes(db, since))
    try {
      const n = JSON.parse(note) as SessionNote;
      if (n.id) out.set(n.id, { ...out.get(n.id), ...n });
    } catch {}
  return [...out.values()];
}

export type LeadFold = { sessions: number; requests: number; tools: number; skipped: string[]; summaries: number; routed: number };

/** Folds Radar's conversations into the ledger: the settled requests not recorded yet. `force` skips the throttle (the
 *  CLI's `radar usage` before it reports). A transcript unchanged since a fold that left nothing unsettled isn't read. */
export function foldLead(
  c: { db: Db; home: { root: string }; cfg: Config },
  o: { now?: number; force?: boolean; env?: NodeJS.ProcessEnv } = {},
): LeadFold {
  const now = o.now ?? nowMs();
  const out: LeadFold = { sessions: 0, requests: 0, tools: 0, skipped: [], summaries: 0, routed: 0 };
  const cursor = (name: string) => cursors.get(c.db, name)?.seq ?? null;
  const setCursor = (name: string, v: number) => cursors.set(c.db, name, v);
  if (!o.force) {
    const last = cursor("lead-ledger");
    if (last != null && now - last < LEAD_FOLD_MS) return out;
  }
  setCursor("lead-ledger", now);
  const env = o.env ? { env: o.env } : {};
  for (const s of leadSessions(c.db, now - LEAD_KEEP_MS)) {
    // Its harness: the one it started on, else whichever can find its transcript.
    const named = s.harness ? adapterOf(s.harness) : undefined;
    const candidates = named ? [named] : ADAPTERS;
    let done = false;
    for (const a of candidates) {
      const h = a.create(c.cfg);
      // A harness with a session log: its file, and the telemetry Radar keeps for the session, say whether there's
      // anything to read and whether it changed. Telemetry alone is enough for one whose log Radar can't find by its
      // id (Codex's interactive app).
      const logged = a.sessionLog?.file(c.home.root, { id: s.id, ...env }) ?? null;
      const file = logged && existsSync(logged) ? logged : null;
      const told = telemetryWritten(a.name, s.id, o.env);
      if (a.sessionLog && !file && told == null) continue;
      if (!h.ledger) {
        if (file) {
          out.skipped.push(`${s.id} (${a.label} can't be read into the ledger yet)`);
          done = true;
          break;
        }
        continue;
      }
      const key = `lead-ledger:${s.id}`;
      const mtime = file || told != null ? Math.max(file ? Math.floor(statSync(file).mtimeMs) : 0, told ?? 0) : null;
      if (mtime != null && cursor(key) === mtime) {
        done = true;
        break;
      }
      // Without a session log (Grok Build), its ledger reads the harness's own report of the session by id.
      const l = h.ledger(c.home.root, s.id, { idleMs: LEAD_IDLE_MS, now, ...env });
      if (!l) continue;
      const tags = usageTags(c.db, null, null, { role: "lead", route: s.route ?? null, machine: "local", harness: a.name, lead: true });
      const r = recordLedgerSince(c.db, null, null, { ...l, harness: l.harness ?? a.name }, tags);
      out.sessions++;
      out.requests += r.requests;
      out.tools += r.tools;
      // Remember the file only once everything in it is in: an unsettled request gets read on the next fold.
      if (mtime != null && l.requests.every((x) => x.settled !== false)) setCursor(key, mtime);
      done = true;
      break;
    }
    if (!done && s.harness && named && !named.create(c.cfg).ledger)
      out.skipped.push(`${s.id} (${named.label} keeps no usage report Radar reads)`);
  }
  try {
    // A run's own report where its harness keeps one by session id (no checkout needed: Grok Build's report, the
    // telemetry Radar keeps), else a summary.
    out.summaries = catchUpSummaries(c.db, (u) => {
      const a = adapterOf(u.harness);
      if (!a || !u.session || (a.sessionLog && telemetryWritten(a.name, u.session, o.env) == null)) return null;
      return a.create(c.cfg).ledger?.(c.home.root, u.session, env) ?? null;
    });
  } catch {}
  try {
    out.routed = backfillLeadRoutes(c.db);
  } catch {}
  return out;
}

/** The configuration a route's text names, as ledger columns; null when it doesn't parse. */
function routeCols(
  text: string | null | undefined,
): { config: string; connection: string; model: string | null; effort: string | null } | null {
  if (!text) return null;
  let r: Route;
  try {
    r = parseRoute(text);
  } catch {
    return null;
  }
  return { config: routeText({ ...r, effort: null }), connection: accountOf(r), model: r.model ?? null, effort: r.effort ?? null };
}

/** Radar's sessions with ledger rows that name no configuration get the one that can be determined: their own note's
 *  route, else, for the session that was going when the lead switched away from a configuration (`lead_switched`), the
 *  configuration it switched from, when its harness is the session's. Otherwise the rows stay unattributed. Returns
 *  the rows stamped. */
export function backfillLeadRoutes(db: Db): number {
  const open = leadSessionsWithoutRoute(db);
  if (!open.length) return 0;
  const noted = new Map<string, string>();
  for (const { note } of leadSessionNotesAt(db))
    try {
      const n = JSON.parse(note) as SessionNote;
      if (n.id && n.route) noted.set(n.id, n.route);
    } catch {}
  const spans = leadSpans(db);
  const switches = leadSwitches(db).flatMap((e) => {
    try {
      const p = JSON.parse(e.payload) as { from?: string };
      return p.from ? [{ at: e.at, from: p.from }] : [];
    } catch {
      return [];
    }
  });
  let n = 0;
  for (const s of open) {
    let cols = routeCols(noted.get(s.session));
    if (!cols)
      for (const sw of switches) {
        // The session going when it switched: its last request before the switch, and no other session's since.
        const before = spans.filter((x) => x.last <= sw.at);
        const going = before.reduce<(typeof before)[number] | null>((a, x) => (!a || x.last > a.last ? x : a), null);
        const from = routeCols(sw.from);
        if (going?.session === s.session && from && from.config.split("/")[0] === s.harness) {
          cols = from;
          break;
        }
      }
    if (cols) n += setSessionRoute(db, s.session, cols);
  }
  return n;
}
