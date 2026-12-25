// Services: what Radar connects to, each one a folder under src/services/<id>/ whose index.ts exports its definition
// (src/services/README.md). A service declares the secrets it needs, how to connect and check it, what the lead is told
// about it, the actions it offers (`radar <id> <verb>`), the sources the conductor polls and any MCP server it brings.
// Everything here is the same for every service; nothing outside a service's folder knows what it calls.
//
// A source polls in batches on its own schedule and hands what it finds to Radar's pipelines (meetings go to ingest),
// keeping its place in its last successful run (job_runs). Polls run inside the conductor's loop, so they must be short
// and network-only; anything slow (reading a meeting with a model) happens in a tab.
import { readFileSync } from "node:fs";
import { type Db, event } from "../data/db.ts";
import { lastJobRunAt, lastOkJobNote, okRunsSince, serviceFoundSince } from "../data/queries/services.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import * as services from "../data/tables/services.ts";
import type { McpServerSpec } from "../harness/mcp.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs, zone } from "../lib/time.ts";
import type { Pipelines } from "../pipelines/pipelines.ts";
import { loadRole } from "../roles/roles.ts";
import { getMeta } from "../secrets/vault.ts";

/** `role`: the role of the agent asking (`lead`, `coder`…), or null for the person at their own shell. */
export type ServiceCtx = { db: Db; home: Home; cfg: Config; log: Logger; actor: string; role?: string | null };

/** The words and flags after `radar <id> <verb>`: the command line's own shape (src/cli/args.ts). */
export type ActionArgs = { pos: string[]; flags: Map<string, string[]> };

/** Who reads what a send puts out, which decides whether it waits for the person (`Grant`): the person themselves
 *  (a DM to them), their team (an internal note, a comment on an issue), other people (a channel, someone's thread), or
 *  anyone as if the person wrote it (a reply to a customer from their account). */
export type Audience = "person" | "team" | "others" | "as-person";

/** What a send would put out: shown to the person when it waits for them, then sent as they left it. */
export type Outgoing = {
  /** Where it goes, for people: "a reply to Dana (Acme) on Intercom". */
  target: string;
  text: string;
  /** What the service needs to send it besides the text (ids, a thread). */
  payload: Record<string, unknown>;
  /** What it answers, shown beside it. */
  context?: string | null;
  link?: string | null;
  /** The asker's note to the person. */
  why?: string | null;
};

/** A write that sends words someone reads: Radar decides whether it goes now or waits for the person (src/services/
 *  outbox.ts), so a service only says what it would send and how to send it. */
export type Send = {
  audience: Audience;
  /** What it would send, from the action's arguments. */
  compose: (c: ServiceCtx, a: ActionArgs) => Promise<Outgoing>;
  /** Sends it; returns where it went (a link) or what happened, in a line. */
  deliver: (c: ServiceCtx, o: Outgoing) => Promise<string>;
};

/** Something a service does on request, run as `radar <id> <verb>` by the person or the lead (and, for a read, the
 *  roles the service names in `readers`). A write that sends words gives `send`; everything else gives `run`, which
 *  returns what to print. */
export type Action = {
  verb: string;
  /** Its entries in `radar help`, each the whole line from `radar <id> <verb>` on. */
  help: string | string[];
  /** read: only looks; write: changes something in the service (recorded as a service_call event). */
  access: "read" | "write";
  /** Its free-text arguments, as a command declares them (src/cli/command.ts `text`): words to search for, a title. */
  text?: { flags?: readonly string[]; pos?: number };
  /** What it prints; a read may also return its `data`, which `--json` prints instead, for scripts. */
  run?: (c: ServiceCtx, a: ActionArgs) => Promise<string | { text: string; data: unknown }>;
  send?: Send;
};

/** Whether the lead's send goes out at once (auto), waits in the person's inbox (ask), or is refused (never). */
export type Grant = "auto" | "ask" | "never";
export const GRANTS: Grant[] = ["auto", "ask", "never"];

/** A send's grant until the person sets one: what other people read waits for them; what only they or their team
 *  read goes at once. */
export const defaultGrant = (a: Audience): Grant => (a === "others" || a === "as-person" ? "ask" : "auto");

/** How a service's setup talks to the person (`radar connect <id>`), supplied by the terminal. */
export type SetupIO = {
  say: (text: string) => void;
  /** A value typed by the person; `secret` hides it as it's typed. */
  ask: (label: string, secret?: boolean) => string;
  open: (url: string) => void;
  /** Whether there's a person at a terminal to answer. */
  interactive: boolean;
};

export type SourceCtx = ServiceCtx & { pipes: Pipelines };

export type Source = {
  id: string;
  doc: string;
  everyMs: number;
  /** Fetches what's new since `cursor` (null the first time) and hands it on; returns the new cursor and a count. */
  poll: (c: SourceCtx, cursor: string | null, now: number) => Promise<{ cursor: string | null; found: number; note?: string }>;
  /** When a source that reads without error but finds nothing for `days` is likely misset (`radar doctor` says so),
   *  and what to check. */
  quiet?: { days: number; hint: string };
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
  /** How to connect it, in a line: shown when it isn't connected (`radar connect <id>` when it has a setup). */
  connect: string;
  /** `radar connect <id>`: walks the person through connecting it, then returns what to print. */
  setup?: (c: ServiceCtx, io: SetupIO) => Promise<string>;
  /** What the lead is told about it while it's connected: what it gives, and when to reach for it. */
  brief?: string;
  actions?: Action[];
  /** Roles besides the lead that may run its read actions. */
  readers?: string[];
  /** A cheap call proving the credentials work: who it's connected as, or why not. */
  check: (c: ServiceCtx) => Promise<{ ok: boolean; account?: string | null; why?: string }>;
  sources: Source[];
  /** An MCP server the service's tools come from, given to the roles named, harness-neutral (src/harness/mcp.ts): what
   * it is and how it signs in. No credential is ever in it; each harness adapter decides how its agent reaches it. */
  mcp?: {
    name: string;
    roles: string[];
    server: (db: Db) => McpServerSpec | null;
    /** Whether one of its tools only reads; anything else is a change, recorded, and refused while access is read. */
    reads?: (tool: string) => boolean;
    /** The header a `header` server gets on each request, for `radar mcp-auth <name>`. */
    /** The header that signs a request in; `retry` after a 401 (a sign-in that refreshes refreshes now). */
    authHeader?: (v: { db: Db; home: Home }, o?: { retry?: boolean }) => Record<string, string> | Promise<Record<string, string>>;
  };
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

/** When a service is read: weekdays (ISO, 1 = Monday), local hours [from, to), and how often. Unset fields fall back to
 * the config's serviceHours and the sources' own frequency. */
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

/** A failure to tell the person as it is: a service not connected, a bad argument, the service refusing. */
export class ServiceError extends Error {
  override name = "ServiceError";
}

const READ_VERBS = /^(get|list|search|find|read|fetch|extract|query|view|show|describe|retrieve|aggregate)$/i;

/** Whether an MCP tool reads, by the verb it starts with, however its name joins its words (get_issue, list-pages,
 *  ListIssues, getIssue, search): the guess for a server that doesn't say. */
export const verbReads = (tool: string) => READ_VERBS.test(/^(?:[A-Z]?[a-z]+|[A-Z]+)(?=[-_A-Z]|$)/.exec(tool)?.[0] ?? "");

/** News for the lead from a service (a send's outcome, a message for Radar): a `service_news` event the lead hears with
 *  the rest of its news (src/lead/wake.ts). */
export const serviceNews = (db: Db, actor: string, service: string, text: string, ticket: string | null = null, more: object = {}) =>
  event(db, actor, "service_news", ticket, { service, text, ...more });

/** The last value of a flag. */
export const flagOf = (a: ActionArgs, k: string): string | undefined => a.flags.get(k)?.at(-1);

/** A flag the action can't do without. */
export function needFlag(a: ActionArgs, k: string, what = `--${k}`): string {
  const v = flagOf(a, k);
  if (!v || v === "true") throw new ServiceError(`missing ${what}`);
  return v;
}

/** Text given as a file's path, or `-` for stdin. */
export function textFrom(a: ActionArgs, k: string): string {
  const from = needFlag(a, k, `--${k} (a file, or - for stdin)`);
  const text = readFileSync(from === "-" ? 0 : from, "utf8");
  if (!text.trim()) throw new ServiceError(`--${k} is empty`);
  return text;
}

/** The grant a send runs under: the person's choice, or its audience's default. Anything that appears as the person
 *  always asks. */
export function grantOf(db: Db, s: Pick<Service, "id" | "actions">, verb: string): Grant {
  const send = s.actions?.find((a) => a.verb === verb)?.send;
  if (!send) throw new ServiceError(`${s.id} ${verb} sends nothing`);
  if (send.audience === "as-person") return "ask";
  const raw = serviceRow(db, s.id)?.settings;
  const set = ((raw ? JSON.parse(raw) : {}) as { grants?: Record<string, Grant> }).grants?.[verb];
  return set && GRANTS.includes(set) ? set : defaultGrant(send.audience);
}

/** Sets a send's grant. The person's alone: an agent (the lead included, which acts as `human:… via lead`) is refused,
 *  and a send that appears as the person can't go without asking. */
export function setGrant(db: Db, actor: string, s: Pick<Service, "id" | "actions">, verb: string, grant: string): void {
  if (!actor.startsWith("human:") || actor.includes(" via "))
    throw new ServiceError("what Radar may send without asking is the person's to set");
  const send = s.actions?.find((a) => a.verb === verb)?.send;
  if (!send)
    throw new ServiceError(
      `${s.id} has no send ${verb}${
        s.actions?.some((a) => a.send)
          ? ` (it has: ${s.actions
              .filter((a) => a.send)
              .map((a) => a.verb)
              .join(", ")})`
          : ""
      }`,
    );
  if (!GRANTS.includes(grant as Grant)) throw new ServiceError(`${verb}: one of ${GRANTS.join(", ")}`);
  if (send.audience === "as-person" && grant === "auto")
    throw new ServiceError(`${s.id} ${verb} appears as you, so it always waits for your OK`);
  const raw = serviceRow(db, s.id)?.settings;
  const set = (raw ? JSON.parse(raw) : {}) as { grants?: Record<string, string> };
  setRow(db, s.id, { settings: JSON.stringify({ ...set, grants: { ...set.grants, [verb]: grant } }) });
  event(db, actor, "service_grant", null, { service: s.id, action: verb, grant });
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

/** A service's own state (which channels it reads, who the person is there): kept with its settings, never a secret. */
export function stateOf<T extends object>(db: Db, s: Pick<Service, "id">): Partial<T> {
  const raw = serviceRow(db, s.id)?.settings;
  return (((raw ? JSON.parse(raw) : {}) as { state?: Partial<T> }).state ?? {}) as Partial<T>;
}

/** Changes a service's own state, keeping what isn't named. */
export function setState<T extends object>(db: Db, s: Pick<Service, "id">, p: Partial<T>): Partial<T> {
  const raw = serviceRow(db, s.id)?.settings;
  const set = (raw ? JSON.parse(raw) : {}) as { state?: Partial<T> };
  const state = { ...set.state, ...p } as Partial<T>;
  setRow(db, s.id, { settings: JSON.stringify({ ...set, state }) });
  return state;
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

/** The sources of connected services that have read without error for at least their `quiet` days and found nothing
 *  in that time: what `radar doctor` names. */
export function quietSources(db: Db, services: Service[], now = nowMs()): { service: Service; source: Source; days: number }[] {
  const out: { service: Service; source: Source; days: number }[] = [];
  for (const s of services) {
    if (!isConnected(db, s)) continue;
    for (const src of s.sources) {
      if (!src.quiet) continue;
      const since = now - src.quiet.days * 86_400_000;
      const r = okRunsSince(db, cursorKey(s, src), since);
      if (r.first !== null && r.first <= since && r.runs > 0 && r.found === 0) out.push({ service: s, source: src, days: src.quiet.days });
    }
  }
  return out;
}

const cursorKey = (s: Service, src: Source) => `svc:${s.id}:${src.id}`;

/** Whether `now` is inside the person's working hours (their time zone). */
export function inHours(h: Pick<Schedule, "days" | "from" | "to">, now: number): boolean {
  const t = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone());
  return h.days.includes(t.dayOfWeek) && t.hour >= h.from && t.hour < h.to;
}

/** One pass over every connected service's due sources. Called by the conductor each tick; cheap when nothing's due. */
export async function pollServices(
  c: SourceCtx,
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
      // The cursor is the last successful run's job_runs note.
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

/** What a role's own file gives it here: MCP servers and services by name (src/roles: `mcp`, `services`). */
export function roleGrants(home: Home | undefined, role: string | null | undefined): { mcp: string[]; services: string[] } {
  if (!home || !role) return { mcp: [], services: [] };
  try {
    const r = loadRole(home, role);
    return { mcp: r.mcp, services: r.services };
  } catch {
    return { mcp: [], services: [] };
  }
}

/** The MCP servers a role gets from connected services, by name: those that name the role, and those it names (`mine`). */
export function mcpServers(db: Db, services: Service[], role: string, mine: string[] = []): Record<string, McpServerSpec> {
  const out: Record<string, McpServerSpec> = {};
  for (const s of services) {
    if (!s.mcp || !(s.mcp.roles.includes(role) || mine.includes(s.mcp.name)) || !isConnected(db, s)) continue;
    const server = s.mcp.server(db);
    if (server) out[s.mcp.name] = server;
  }
  return out;
}
