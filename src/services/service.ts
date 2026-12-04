// Services: what Radar connects to, each described once (docs/plans/services.md). This is the lean framework the plan
// calls for: a service declares the secrets it needs, how to check it works, and the sources the conductor polls.
// Grants, subscriptions and write actions come with the first service that writes (Slack).
//
// A source polls in batches on its own schedule and hands what it finds to Radar's pipelines (meetings go to ingest),
// keeping its place in its last successful run (job_runs). Polls run inside the conductor's loop but are short, network-only, and
// spaced by `everyMs`; anything slow (reading a meeting with a model) happens in a tab, never here.
import { type Db, event } from "../data/db.ts";
import { lastJobRunAt, lastOkJobNote, serviceFoundSince } from "../data/queries/services.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import * as services from "../data/tables/services.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs, zone } from "../lib/time.ts";
import { getMeta } from "../secrets/vault.ts";

export type ServiceCtx = { db: Db; home: Home; cfg: Config; log: Logger; actor: string };

export type Source = {
  id: string;
  doc: string;
  everyMs: number;
  /** Fetches what's new since `cursor` (null the first time) and stores it; returns the new cursor and a count. */
  poll: (c: ServiceCtx, cursor: string | null, now: number) => Promise<{ cursor: string | null; found: number; note?: string }>;
};

/** A choice the person makes about a service on its page (or `radar services set <id> --<key> <value>`). */
export type ServiceOption = { key: string; label: string; doc: string; choices: { value: string; label: string }[]; default: string };

export type Service = {
  id: string;
  name: string;
  doc: string;
  /** Vault names it needs; it counts as connected when all exist (unless it says otherwise with `connected`). */
  secrets: string[];
  /** For a service whose sign-in lives outside the vault (a CLI's own login). */
  connected?: (db: Db) => boolean;
  options?: ServiceOption[];
  connect: string;
  /** A cheap call proving the credentials work: who it's connected as, or why not. */
  check: (c: ServiceCtx) => Promise<{ ok: boolean; account?: string | null; why?: string }>;
  sources: Source[];
  /** A hosted MCP server the service's tools come from, given to the roles named (src/harness: --mcp-config). The
   * server's config is Claude Code's; any credential comes from a headersHelper, never the config itself. */
  mcp?: { name: string; roles: string[]; server: (db: Db) => Record<string, unknown> | null };
};

export type ServiceRow = {
  id: string;
  status: string;
  account: string | null;
  last_ok_at: number | null;
  last_error: string | null;
  last_polled_at: number | null;
  settings: string;
  updated_at: number;
};

/** When a service is read: weekdays (ISO, 1 = Monday), local hours [from, to), and how often. Each service has its
 * own; one it hasn't been given falls back to the config's serviceHours and the source's own frequency. */
export type Schedule = { days: number[]; from: number; to: number; everyMins: number };

export function scheduleOf(db: Db, cfg: Pick<Config, "serviceHours">, s: Pick<Service, "id" | "sources">): Schedule {
  const raw = serviceRow(db, s.id)?.settings;
  const set = (raw ? JSON.parse(raw) : {}) as Partial<Schedule>;
  const everyMins = Math.max(...s.sources.map((x) => x.everyMs / 60_000), 1);
  return {
    days: set.days ?? cfg.serviceHours.days,
    from: set.from ?? cfg.serviceHours.from,
    to: set.to ?? cfg.serviceHours.to,
    everyMins: set.everyMins ?? everyMins,
  };
}

export class ServiceError extends Error {
  override name = "ServiceError";
}

/** Changes a service's schedule (validated), keeping what isn't named. */
export function setSchedule(db: Db, actor: string, s: Pick<Service, "id">, p: Partial<Schedule>): Schedule {
  const row = serviceRow(db, s.id);
  const next = { ...(row?.settings ? (JSON.parse(row.settings) as Partial<Schedule>) : {}), ...p };
  if (
    next.days !== undefined &&
    (!Array.isArray(next.days) || !next.days.length || !next.days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7))
  )
    throw new ServiceError("days: one or more of 1-7 (1 = Monday)");
  if (next.from !== undefined && !(Number.isInteger(next.from) && next.from >= 0 && next.from <= 23))
    throw new ServiceError("from: an hour, 0-23");
  if (next.to !== undefined && !(Number.isInteger(next.to) && next.to >= 1 && next.to <= 24)) throw new ServiceError("to: an hour, 1-24");
  if (next.from !== undefined && next.to !== undefined && next.from >= next.to) throw new ServiceError("from must be before to");
  if (next.everyMins !== undefined && !(Number.isInteger(next.everyMins) && next.everyMins >= 15 && next.everyMins <= 1440))
    throw new ServiceError("everyMins: 15 to 1440");
  setRow(db, s.id, { settings: JSON.stringify(next) });
  event(db, actor, "service_schedule", null, { service: s.id, ...p });
  return next as Schedule;
}

/** The person's choice for one of a service's options, or its default. */
export function optionOf(db: Db, s: Pick<Service, "id" | "options">, key: string): string {
  const o = s.options?.find((x) => x.key === key);
  if (!o) throw new ServiceError(`no option ${key}`);
  const raw = serviceRow(db, s.id)?.settings;
  const v = ((raw ? JSON.parse(raw) : {}) as { options?: Record<string, string> }).options?.[key];
  return v && o.choices.some((c) => c.value === v) ? v : o.default;
}

/** Sets one of a service's options to one of its choices. */
export function setOption(db: Db, actor: string, s: Pick<Service, "id" | "options">, key: string, value: string): void {
  const o = s.options?.find((x) => x.key === key);
  if (!o)
    throw new ServiceError(
      `${s.id} has no option ${key}${s.options?.length ? ` (it has: ${s.options.map((x) => x.key).join(", ")})` : ""}`,
    );
  if (!o.choices.some((c) => c.value === value)) throw new ServiceError(`${key}: one of ${o.choices.map((c) => c.value).join(", ")}`);
  const raw = serviceRow(db, s.id)?.settings;
  const set = (raw ? JSON.parse(raw) : {}) as { options?: Record<string, string> };
  setRow(db, s.id, { settings: JSON.stringify({ ...set, options: { ...set.options, [key]: value } }) });
  event(db, actor, "service_option", null, { service: s.id, [key]: value });
}

export const SERVICE_STATUSES = ["connected", "error", "not_connected"] as const;

export function serviceRow(db: Db, id: string): ServiceRow | null {
  return services.get(db, id) ?? null;
}

function setRow(db: Db, id: string, p: Partial<Omit<ServiceRow, "id">>): void {
  const old = serviceRow(db, id);
  const next = {
    status: "not_connected",
    account: null,
    last_ok_at: null,
    last_error: null,
    last_polled_at: null,
    settings: "{}",
    ...old,
    ...p,
    updated_at: nowMs(),
  };
  services.upsert(db, { id, ...next });
}

export const isConnected = (db: Db, s: Service) => (s.connected ? s.connected(db) : s.secrets.every((n) => getMeta(db, n)));

/** Checks a service and records the result (status, account, error). */
export async function checkService(c: ServiceCtx, s: Service): Promise<ServiceRow> {
  if (!isConnected(c.db, s)) setRow(c.db, s.id, { status: "not_connected", last_error: null });
  else {
    try {
      const r = await s.check(c);
      if (r.ok) setRow(c.db, s.id, { status: "connected", account: r.account ?? null, last_ok_at: nowMs(), last_error: null });
      else setRow(c.db, s.id, { status: "error", last_error: r.why ?? "the check failed" });
    } catch (e) {
      setRow(c.db, s.id, { status: "error", last_error: (e as Error).message.slice(0, 500) });
    }
  }
  return serviceRow(c.db, s.id) as ServiceRow;
}

const cursorKey = (s: Service, src: Source) => `svc:${s.id}:${src.id}`;

/** Whether `now` is inside the person's working hours (their time zone). */
export function inHours(h: Pick<Schedule, "days" | "from" | "to">, now: number): boolean {
  const t = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone());
  return h.days.includes(t.dayOfWeek) && t.hour >= h.from && t.hour < h.to;
}

/** One pass over every connected service's due sources. Called by the conductor each tick; cheap when nothing's due. */
export async function pollServices(
  c: ServiceCtx,
  services: Service[],
  now = nowMs(),
  o: { force?: boolean } = {},
): Promise<{ polled: string[]; found: number }> {
  const out = { polled: [] as string[], found: 0 };
  for (const s of services) {
    if (!isConnected(c.db, s)) continue;
    const sched = scheduleOf(c.db, c.cfg, s);
    if (!o.force && !inHours(sched, now)) continue;
    for (const src of s.sources) {
      const key = cursorKey(s, src);
      const lastAt = lastJobRunAt(c.db, key);
      if (!o.force && lastAt && now - lastAt < sched.everyMins * 60_000) continue;
      // The cursor is kept as text in job_runs' note (cursors holds numbers); the last successful run's note is it.
      const prev = lastOkJobNote(c.db, key);
      try {
        const r = await src.poll(c, prev?.note ? (JSON.parse(prev.note) as { cursor: string | null }).cursor : null, now);
        jobRuns.insert(c.db, { job: key, at: now, status: "ok", note: JSON.stringify({ cursor: r.cursor, found: r.found }) });
        setRow(c.db, s.id, { status: "connected", last_ok_at: now, last_polled_at: now, last_error: null });
        if (r.found) {
          event(c.db, c.actor, "service_found", null, { service: s.id, source: src.id, found: r.found, note: r.note });
          c.log.info("service.poll", `${s.name} ${src.id}: ${r.found} new${r.note ? ` (${r.note})` : ""}`);
        }
        out.polled.push(key);
        out.found += r.found;
      } catch (e) {
        const why = (e as Error).message.slice(0, 500);
        jobRuns.insert(c.db, { job: key, at: now, status: "error", note: why });
        setRow(c.db, s.id, { status: "error", last_error: why, last_polled_at: now });
        c.log.warn("service.poll_failed", `${s.name} ${src.id}: ${why}`);
      }
    }
  }
  return out;
}

/** What the Services page and `radar services` show for one service. */
export function serviceView(db: Db, cfg: Pick<Config, "serviceHours">, s: Service) {
  const row = serviceRow(db, s.id);
  const since = nowMs() - 7 * 86_400_000;
  const found = serviceFoundSince(db, s.id, since);
  return {
    id: s.id,
    name: s.name,
    doc: s.doc,
    connect: s.connect,
    connected: isConnected(db, s),
    status: isConnected(db, s) ? (row?.status ?? "connected") : "not_connected",
    account: row?.account ?? null,
    lastOkAt: row?.last_ok_at ?? null,
    lastError: row?.last_error ?? null,
    lastPolledAt: row?.last_polled_at ?? null,
    schedule: scheduleOf(db, cfg, s),
    foundThisWeek: found,
    sources: s.sources.map((x) => ({ id: x.id, doc: x.doc })),
    options: (s.options ?? []).map((o) => ({ key: o.key, label: o.label, doc: o.doc, choices: o.choices, value: optionOf(db, s, o.key) })),
  };
}

/** Services that need the person's attention, for "Needs fixing", from what the last check or poll recorded. */
export function serviceProblems(db: Db): string[] {
  const rows = services.list(db, { status: "error" }, { order: [["id", "asc"]] });
  return rows.map(
    (r) => `${r.id[0]?.toUpperCase()}${r.id.slice(1)} isn't working: ${r.last_error ?? "unknown"} (fix: radar connect ${r.id})`,
  );
}

/** The MCP servers a role gets from connected services (name -> Claude Code server config). */
export function mcpServers(db: Db, services: Service[], role: string): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const s of services) {
    if (!s.mcp?.roles.includes(role) || !isConnected(db, s)) continue;
    const server = s.mcp.server(db);
    if (server) out[s.mcp.name] = server;
  }
  return out;
}
