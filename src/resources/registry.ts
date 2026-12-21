// The resource registry: every kind of record Radar keeps, described once, with the same create / read / patch /
// delete operations whether they're called from the CLI (`radar get|create|patch|delete`) or the web UI's API. Each
// resource declares its fields and, per field, who may set it:
//   rw      create and patch
//   create  only when creating (identity: a repo's name, a relation's ends)
//   ro      Radar sets it (claims, attempts, timestamps, computed views); shown, never written directly
// Domain rules live in the modules the resources call (tickets.ts, repos.ts, pool.ts, config.ts), so there is one
// rule per fact no matter which interface you use. Every change appends an event; events themselves are read-only.

import { existsSync, rmSync } from "node:fs";
import { type Db, event, tx } from "../data/db.ts";
import { openBlockerIds, relationsTouching } from "../data/queries/resources.ts";
import * as events from "../data/tables/events.ts";
import * as relations from "../data/tables/relations.ts";
import * as tickets from "../data/tables/tickets.ts";
import * as workers from "../data/tables/workers.ts";
import { harnessNames } from "../harness/registry.ts";
import { captureCodeEdit } from "../learn/code-edits.ts";
import { type Config, ConfigError, DEFAULT_CONFIG, loadConfig, patchConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { point } from "../lib/modules.ts";
import { nowMs, parseWhen } from "../lib/time.ts";
import {
  getMachine,
  listMachines,
  type Machine,
  MachineError,
  type MachinePatch,
  type MachineRepo,
  patchMachine,
  setMachineRepo,
} from "../machines/machines.ts";
import { MemoryError } from "../memory/notes.ts";
import { index as indexSearch, unindex } from "../memory/search.ts";
import { deleteSlot, type PoolCtx, PoolError, removeRepo, repairSlot, slotsOf, updateRepo } from "../pool/pool.ts";
import { addRepo, findRepo, LAND_BY, LANDS, listRepos, PUSH_ON, type Repo, remotesOf, TRUNK_PUSH } from "../pool/repos.ts";
import { heldWaiting, prHold } from "../prs/hold.ts";
import {
  canMerge,
  getPr,
  listPrs,
  optionalFailing,
  PR_STAGES,
  PrError,
  type PrRow,
  prStage,
  prStatus,
  setShepherd,
  setShepherdOn,
} from "../prs/prs.ts";
import { autonomyOf, holdText, LEVELS, leadQueueBlocked, queueHeld, setAutonomy } from "../tasks/autonomy.ts";
import { contextPath, readContext, writeContext } from "../tasks/context.ts";
import { FINISH_TO, type FinishTo, handBackClaimed } from "../tasks/finish.ts";
import { EFFORTS, RISKS, setRisk } from "../tasks/risk.ts";
import {
  createStream,
  deleteStream,
  getStream,
  listStreams,
  patchStream,
  type Stream,
  StreamError,
  type StreamInput,
  streamOf,
  streamWarnings,
} from "../tasks/streams.ts";
import {
  createTicket,
  deleteTicket,
  getTicket,
  listTickets,
  PROPOSED,
  patchTicket,
  RELATIONS,
  type RelationKind,
  readyTickets,
  relate,
  STATUSES,
  type Status,
  searchEvents,
  type Ticket,
  TicketError,
  TYPES,
  ticketDefaults,
  unfiled,
  unrelate,
} from "../tasks/tickets.ts";
import { ask } from "./asks.ts";
import { belief, commitment, journal, note, rule, source } from "./memory.ts";
import { draft, edit, voice } from "./voices.ts";

export type Ctx = { db: Db; home: Home; cfg: Config; log: Logger; actor: string };

export type FieldType = "string" | "text" | "int" | "bool" | "timestamp" | "enum" | "list" | "argv" | "json" | "ref";
export type Access = "rw" | "create" | "ro";
export type Field = {
  type: FieldType;
  access: Access;
  doc: string;
  values?: readonly string[];
  nullable?: boolean;
  /** For `ref`: the resource it points at. */
  ref?: string;
  /** Required when creating. */
  required?: boolean;
  /** Not a column: computed on read, or an input handled by the resource (context, blocked_by). */
  virtual?: boolean;
};

export type Record_ = Record<string, unknown>;

export type Resource = {
  name: string;
  plural: string;
  doc: string;
  /** How an id looks. */
  id: string;
  fields: Record<string, Field>;
  /** Columns a table view shows. */
  columns: string[];
  /** Long fields the web UI's lists leave out (a whole document per row); reading one record has them. */
  heavy?: string[];
  /** Filters `list` understands (name -> doc). */
  filters: Record<string, string>;
  list(c: Ctx, filter: Record<string, string>): Record_[];
  get(c: Ctx, id: string): Record_ | null;
  create?(c: Ctx, input: Record_): Record_;
  patch?(c: Ctx, id: string, input: Record_): Record_;
  delete?(c: Ctx, id: string): Record_;
  /** Why an operation isn't offered, shown instead of "not supported". */
  why?: Partial<Record<"create" | "patch" | "delete", string>>;
};

export class ResourceError extends Error {
  override name = "ResourceError";
}

// ---------------------------------------------------------------------------------------------------------- inputs

/** Converts a value given on the command line (always a string) or in JSON to the field's type, or throws. */
export function coerce(name: string, f: Field, raw: unknown): unknown {
  const bad = (want: string) => new ResourceError(`${name}: expected ${want}, got ${JSON.stringify(raw)}`);
  if (raw === null || (typeof raw === "string" && (raw === "null" || (raw === "" && f.nullable)))) {
    if (f.nullable) return null;
    throw new ResourceError(`${name} can't be empty`);
  }
  const s = typeof raw === "string" ? raw : null;
  switch (f.type) {
    case "string":
    case "text":
    case "ref":
      if (typeof raw !== "string") throw bad("text");
      return raw;
    case "int": {
      const n = s !== null ? Number(s) : raw;
      if (!Number.isInteger(n)) throw bad("a whole number");
      return n;
    }
    case "bool":
      if (typeof raw === "boolean") return raw;
      if (s !== null && /^(true|yes|1|on)$/i.test(s)) return true;
      if (s !== null && /^(false|no|0|off)$/i.test(s)) return false;
      throw bad("true or false");
    case "timestamp": {
      if (typeof raw === "number" && Number.isInteger(raw)) return raw;
      try {
        return parseWhen(raw, name);
      } catch {
        throw bad("a date (2026-12-01, 2026-12-01T09:00), an ISO instant, a duration from now (P2D) or ms");
      }
    }
    case "enum":
      if (typeof raw !== "string" || !f.values?.includes(raw)) throw bad(`one of ${f.values?.join(", ")}`);
      return raw;
    case "list":
      if (Array.isArray(raw) && raw.every((x) => typeof x === "string")) return raw;
      if (s !== null)
        return s.startsWith("[")
          ? parseJson(name, s)
          : s
              .split(",")
              .map((x) => x.trim())
              .filter(Boolean);
      throw bad("a list");
    case "argv":
      if (Array.isArray(raw) && raw.every((x) => typeof x === "string")) return raw;
      if (s !== null) return s.startsWith("[") ? parseJson(name, s) : s.split(/\s+/).filter(Boolean);
      throw bad("a command");
    case "json":
      return s !== null ? parseJson(name, s) : raw;
  }
}

function parseJson(name: string, s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    throw new ResourceError(`${name}: not valid JSON: ${s}`);
  }
}

/** Fields a module adds to a resource (the fit module: a ticket's kind, facets and size). They're set with the
 *  resource's own create and patch, from every interface (`radar new --kind`, `radar patch ticket <id> --kind`, the web
 *  API), and the module stores them in its own tables. */
export type ModuleFields = {
  resource: string;
  fields: Record<string, Field>;
  /** Throws a ResourceError when the values given don't fit. Runs before anything is written; `id` is null on create. */
  check?: (c: Ctx, values: Record_, id: string | null) => void;
  /** Stores the values given for record `id`, in the transaction that created or changed it. */
  apply: (c: Ctx, id: string, values: Record_) => void;
  /** The values it holds for record `id`, shown with the record (`radar get`, the web API). Fields it leaves out aren't
   *  shown. */
  read?: (c: Ctx, id: string) => Record_;
};
export const RESOURCE_FIELDS = point<ModuleFields>("resource-fields");

const moduleFields = (r: Resource): ModuleFields[] => RESOURCE_FIELDS.list().filter((m) => m.resource === r.name);

/** The record with what the loaded modules hold for it. */
function withModules(c: Ctx, r: Resource, v: Record_): Record_ {
  const id = v.id ?? v.name;
  if (id === undefined || id === null) return v;
  let out = v;
  for (const m of moduleFields(r)) if (m.read) out = { ...out, ...m.read(c, String(id)) };
  return out;
}

/** A resource's fields: its own, then those the loaded modules add (one that repeats its own is ignored). */
export function fieldsOf(r: Resource): Record<string, Field> {
  const out = { ...r.fields };
  for (const m of moduleFields(r)) for (const [k, f] of Object.entries(m.fields)) if (!(k in out)) out[k] = f;
  return out;
}

/** `input` split into the resource's own fields and each module's, checked by the module. */
function splitInput(c: Ctx, r: Resource, input: Record_, id: string | null): { own: Record_; mods: [ModuleFields, Record_][] } {
  const own: Record_ = { ...input };
  const mods: [ModuleFields, Record_][] = [];
  for (const m of moduleFields(r)) {
    const values: Record_ = {};
    for (const k of Object.keys(m.fields))
      if (k in own && !(k in r.fields)) {
        values[k] = own[k];
        delete own[k];
      }
    if (Object.keys(values).length) {
      m.check?.(c, values, id);
      mods.push([m, values]);
    }
  }
  return { own, mods };
}

/** Checks `input` against the resource's fields for `op` and coerces each value. Unknown, read-only and (for patch)
 * create-only fields are refused with a message saying why. */
export function prepareInput(r: Resource, op: "create" | "patch", input: Record_): Record_ {
  const fields = fieldsOf(r);
  const out: Record_ = {};
  for (const [k, v] of Object.entries(input)) {
    const f = fields[k];
    if (!f) throw new ResourceError(`${r.name} has no field ${k} (fields: ${Object.keys(fields).join(", ")})`);
    if (f.access === "ro") throw new ResourceError(`${r.name}.${k} is read-only: ${f.doc}`);
    if (op === "patch" && f.access === "create") throw new ResourceError(`${r.name}.${k} is set when it's created and can't change`);
    out[k] = coerce(`${r.name}.${k}`, f, v);
  }
  if (op === "create")
    for (const [k, f] of Object.entries(fields))
      if (f.required && !(k in out))
        throw new ResourceError(`${r.name}.${k} is required${f.doc ? `: --${k.replace(/_/g, "-")}, ${f.doc}` : ""}`);
  return out;
}

/** Text fields with `add` after what they hold now, a blank line apart: a patch that adds to a brief or a body
 *  rather than replacing it. */
function appended(r: Resource, cur: Record_, input: Record_, add: Record<string, string>): Record_ {
  const out: Record_ = {};
  const fields = fieldsOf(r);
  for (const [k, text] of Object.entries(add)) {
    const f = fields[k];
    if (!f) throw new ResourceError(`${r.name} has no field ${k} (fields: ${Object.keys(fields).join(", ")})`);
    if (f.type !== "text" && f.type !== "string") throw new ResourceError(`${r.name}.${k} isn't text, so nothing can be appended to it`);
    if (k in input) throw new ResourceError(`${r.name}.${k}: set it or append to it, not both`);
    const was = typeof cur[k] === "string" ? (cur[k] as string).trimEnd() : "";
    out[k] = was ? `${was}\n\n${text.trim()}` : text.trim();
  }
  return out;
}

const pc = (c: Ctx): PoolCtx => ({ db: c.db, home: c.home, log: c.log, actor: c.actor, budget: c.cfg.budget });
const pick = (o: Record_, keys: string[]) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

// --------------------------------------------------------------------------------------------------------- tickets

const indexTicket = (c: Ctx, t: Ticket) =>
  indexSearch(c.db, "ticket", `ticket:${t.id}`, t.title, [t.brief, t.handoff, readContext(c.home, t.id) ?? ""].join("\n"));

/** Something a module knows about a ticket, shown with it: `radar show`, its page, its record's `facts`. */
export type TicketFact = { label: string; text: string; url?: string | null };

/** What modules know about a ticket (the trackers module: its issue). */
export const TICKET_FACTS = point<(c: { db: Db }, t: Ticket) => TicketFact[]>("ticket-facts");

export const ticketFacts = (c: { db: Db }, t: Ticket): TicketFact[] => TICKET_FACTS.list().flatMap((f) => f(c, t));

const ticketView = (c: Ctx, t: Ticket): Record_ => ({
  ...t,
  facts: ticketFacts(c, t),
  blocked_by: openBlockerIds(c.db, t.id),
  context: readContext(c.home, t.id),
  context_path: existsSync(contextPath(c.home, t.id)) ? contextPath(c.home, t.id) : null,
});

const ticket: Resource = {
  name: "ticket",
  plural: "tickets",
  doc: "A unit of work. Blocked and ready are derived from relations; claims are leases the conductor manages.",
  id: "rd-xxxxxx",
  columns: ["id", "priority", "status", "repo", "title"],
  heavy: ["brief", "handoff", "context"],
  filters: { status: "comma-separated statuses", repo: "repo name", ready: "true: only tickets ready to start" },
  fields: {
    id: { type: "string", access: "ro", doc: "assigned on create" },
    title: { type: "string", access: "rw", doc: "one line", required: true },
    type: { type: "enum", access: "rw", values: TYPES, doc: "task, bug, epic or chore" },
    status: { type: "enum", access: "rw", values: STATUSES, doc: "lifecycle; moving a claimed ticket hands its checkout back first" },
    priority: { type: "int", access: "rw", doc: "0 (urgent) to 4 (someday)" },
    repo: { type: "ref", ref: "repo", access: "rw", nullable: true, doc: "repo to work in; fixed once the branch exists" },
    base: {
      type: "string",
      access: "rw",
      nullable: true,
      doc: "branch to start from (repo default when empty). Once the branch exists it changes only while the ticket isn't running, to a branch the repo has (one filed with the wrong base). A local trunk works: new work starts from it, and land: local puts the work back on it",
    },
    model: {
      type: "string",
      access: "rw",
      nullable: true,
      doc: "the configuration this ticket runs on instead of its role's: harness/connection/model[@effort], e.g. claude/subscription/opus or pi/openrouter/<model> (radar models shows what's available). Empty: its role's routes",
    },
    land: {
      type: "enum",
      access: "rw",
      values: LANDS,
      nullable: true,
      doc: "how the work lands: pr (pushed, a pull request opens once the review passes) or local (never pushed, no PR: it waits in review for `radar land`, which puts its commits on the base). Empty: its epic's, its stream's, else the repo's. Set it on an epic and every ticket under it follows",
    },
    stream: {
      type: "string",
      access: "rw",
      nullable: true,
      doc: "the workstream it's in (radar stream), by hand. Empty: whichever stream matches it (its PR's branches, its epic, a stream:<name> label, its base, its repo), else General",
    },
    role: {
      type: "string",
      access: "rw",
      nullable: true,
      doc: "worker role: coder, researcher, writer, analyst… (default: coder with a repo, else researcher)",
    },
    branch: { type: "string", access: "ro", nullable: true, doc: "set at the first claim, never renamed" },
    brief: { type: "text", access: "rw", doc: "what to do: short and specific" },
    handoff: { type: "text", access: "rw", doc: "latest notes for whoever picks it up next" },
    acceptance: { type: "json", access: "rw", doc: 'list of {"text": "...", "done": false}' },
    labels: { type: "list", access: "rw", doc: "comma-separated" },
    assignee: {
      type: "string",
      access: "rw",
      nullable: true,
      doc: "who owns it: a person, or \"lead\" (the lead's to move on; a review or parked ticket stays out of the person's inbox)",
    },
    defer_until: { type: "timestamp", access: "rw", nullable: true, doc: "not ready before this time" },
    risk: {
      type: "enum",
      access: "rw",
      values: RISKS,
      nullable: true,
      doc: "standard, or full (a GMP repo, migrations, auth, validation…); never below the repo's",
    },
    effort: {
      type: "enum",
      access: "rw",
      values: EFFORTS,
      nullable: true,
      doc: "how hard the worker thinks: medium, high (the floor at full risk), xhigh (critical, with why); never max",
    },
    effort_why: { type: "text", access: "rw", nullable: true, doc: "why the effort was raised (required for xhigh)" },
    backlog_why: {
      type: "text",
      access: "rw",
      nullable: true,
      doc: "why it waits in backlog (what it's waiting on). The lead must give one to file a ticket there (radar new … --backlog --why); moving one there later, radar status <id> backlog --why",
    },
    close_why: {
      type: "text",
      access: "rw",
      nullable: true,
      virtual: true,
      doc: "with a move to done or cancelled: why it closed, kept as close_reason (radar status <id> cancelled --why)",
    },
    unshipped: {
      type: "text",
      access: "rw",
      nullable: true,
      virtual: true,
      doc: "with a move to done: why its own commits never ship (they're on its base another way, or another PR carries them). Without it, done is refused while they haven't (radar status <id> done --unshipped)",
    },
    context: { type: "text", access: "rw", nullable: true, virtual: true, doc: "long-form markdown context (stored as a file)" },
    blocked_by: { type: "list", access: "create", virtual: true, doc: "ticket ids this waits on (later: relation resource)" },
    parent: { type: "ref", ref: "ticket", access: "create", virtual: true, doc: "parent ticket (an epic)" },
    discovered_from: { type: "ref", ref: "ticket", access: "create", virtual: true, doc: "ticket whose work turned this up" },
    facts: {
      type: "json",
      access: "ro",
      virtual: true,
      doc: "what modules know about it, each {label, text, url}: its tracker issue (the trackers module)",
    },
    claimed_by: { type: "string", access: "ro", nullable: true, doc: "worker holding the lease" },
    claim_epoch: { type: "int", access: "ro", doc: "fencing token, bumped on every claim" },
    lease_expires_at: { type: "timestamp", access: "ro", nullable: true, doc: "when the claim lapses without a heartbeat" },
    attempts: { type: "int", access: "ro", doc: "failed starts; reset when a parked ticket is moved back to todo" },
    last_error: { type: "text", access: "ro", nullable: true, doc: "why the last attempt failed" },
    close_reason: { type: "text", access: "ro", nullable: true, doc: "set when done or cancelled" },
    created_by: { type: "string", access: "ro", doc: "who filed it" },
    created_at: { type: "timestamp", access: "ro", doc: "" },
    updated_at: { type: "timestamp", access: "ro", doc: "" },
  },
  list(c, f) {
    const ts =
      f.ready === "true"
        ? readyTickets(c.db, nowMs(), { repo: f.repo })
        : listTickets(c.db, { status: f.status ? (f.status.split(",") as Status[]) : undefined, repo: f.repo });
    return ts.map((t) => ticketView(c, t));
  },
  get(c, id) {
    const t = getTicket(c.db, id);
    return t ? ticketView(c, t) : null;
  },
  create(c, i) {
    const acceptance = i.acceptance as { text: string }[] | string[] | undefined;
    // In a stream at autonomy 0 (off) only the person queues work: what the lead files there is a proposal, the
    // person's to queue (src/tasks/autonomy.ts).
    // An epic is a container: it's filed in backlog (src/tasks/tickets.ts).
    // What it's filed with, and the defaults of where it's filed (its stream's base, a follow-up's repo and stream:
    // ticketDefaults), so the checks below read the stream it will be in. `--repo none` (or a role) says it's not code.
    const filed = ticketDefaults(c.db, {
      title: i.title as string,
      type: i.type as Ticket["type"] | undefined,
      status: (i.status as "backlog" | "todo" | undefined) ?? (i.type === "epic" ? "backlog" : "todo"),
      backlogWhy: (i.backlog_why as string | null | undefined) ?? null,
      priority: i.priority as number | undefined,
      repo: i.repo === "none" ? null : (i.repo as string | null | undefined),
      base: i.base as string | null | undefined,
      land: (i.land as "pr" | "local" | null | undefined) ?? null,
      stream: i.stream as string | null | undefined,
      model: (i.model as string | null | undefined) ?? null,
      role: (i.role as string | null | undefined) ?? null,
      brief: i.brief as string | undefined,
      acceptance: acceptance?.map((a) => (typeof a === "string" ? a : a.text)),
      labels: i.labels as string[] | undefined,
      assignee: (i.assignee as string | null | undefined) ?? null,
      blockedBy: i.blocked_by as string[] | undefined,
      parent: (i.parent as string | undefined) ?? null,
      discoveredFrom: (i.discovered_from as string | undefined) ?? null,
    });
    if (filed.status === "todo") {
      const name = streamOf(c.db, unfiled(filed)).stream;
      const held = queueHeld(c.cfg, c.actor, name ? getStream(c.db, name) : null);
      if (held) throw new ResourceError(held);
      const off = leadQueueBlocked(c.cfg, c.actor, name ? getStream(c.db, name) : null);
      if (off) {
        filed.status = "backlog";
        filed.labels = [...new Set([...(filed.labels ?? []), PROPOSED])];
        filed.assignee = null;
        filed.backlogWhy = `${name ? `stream ${name}` : "General"} is at autonomy 0 (off): the person queues its work`;
      }
    }
    const t = createTicket(c.db, c.actor, filed);
    if (i.status && i.status !== "todo" && i.status !== "backlog") throw new ResourceError("a new ticket starts in todo or backlog");
    if (typeof i.context === "string" && i.context) writeContext(c.home, t, i.context);
    if (i.handoff || i.defer_until !== undefined) patchTicket(c.db, c.actor, t.id, pick(i, ["handoff", "defer_until"]));
    if (i.risk !== undefined || i.effort !== undefined)
      setRisk(c.db, c.actor, t.id, {
        risk: i.risk as string | undefined,
        effort: i.effort as string | undefined,
        why: i.effort_why as string | undefined,
      });
    indexTicket(c, getTicket(c.db, t.id) as Ticket);
    return ticketView(c, getTicket(c.db, t.id) as Ticket);
  },
  patch(c, id, i) {
    let t = getTicket(c.db, id);
    if (!t) throw new ResourceError(`no ticket ${id}`);
    const { context, status, risk, effort, effort_why, backlog_why, close_why, unshipped, ...rest } = i;
    const leave = typeof unshipped === "string" && unshipped.trim() ? unshipped.trim() : undefined;
    if (leave && status !== "done") throw new ResourceError(`unshipped goes with a move to done (radar status ${id} done --unshipped "…")`);
    const closeWhy = typeof close_why === "string" && close_why.trim() ? close_why.trim() : null;
    if (closeWhy && status !== "done" && status !== "cancelled")
      throw new ResourceError(`close_why goes with a move to done or cancelled (radar status ${id} cancelled --why "…")`);
    if (risk !== undefined || effort !== undefined)
      setRisk(c.db, c.actor, id, {
        risk: risk as string | undefined,
        effort: effort as string | undefined,
        why: effort_why as string | undefined,
      });
    // A claimed ticket holds a checkout: changing its status goes through the hand-back (work saved, slot freed). While
    // its worker still runs, the worker is asked to stop and does it (the ticket stays in progress for those seconds).
    if (status !== undefined && status !== t.status && t.status === "in_progress" && t.claimed_by) {
      if (!FINISH_TO.includes(status as FinishTo)) throw new ResourceError(`a claimed ticket can go to ${FINISH_TO.join(", ")}`);
      handBackClaimed(c, c.actor, id, status as FinishTo, { handoff: rest.handoff as string | undefined });
      delete rest.handoff;
      t = getTicket(c.db, id) as Ticket;
    } else if (status !== undefined) rest.status = status;
    if (rest.status === "todo" && t.status !== "todo") {
      const name = streamOf(c.db, t).stream;
      const held = queueHeld(c.cfg, c.actor, name ? getStream(c.db, name) : null);
      if (held) throw new ResourceError(`${id}: ${held}`);
      if (leadQueueBlocked(c.cfg, c.actor, name ? getStream(c.db, name) : null))
        throw new ResourceError(
          `${name ? `stream ${name}` : "General"} is at autonomy 0 (off): only the person queues its work. Leave ${id} for them (it's on the stream's page), or ask them (radar ask)`,
        );
    }
    const wasReview = t.status === "review";
    // Why it waits in backlog: the reason of the move there, or (already there) a new reason.
    const why = typeof backlog_why === "string" && backlog_why.trim() ? backlog_why.trim() : null;
    if (Object.keys(rest).length)
      patchTicket(c.db, c.actor, id, rest as Parameters<typeof patchTicket>[3], {
        ...(rest.status === "backlog" && why ? { reason: why } : closeWhy ? { reason: closeWhy } : {}),
        unshipped: leave,
      });
    if (backlog_why !== undefined && rest.status !== "backlog") {
      if ((getTicket(c.db, id) as Ticket).status !== "backlog")
        throw new ResourceError(`${id} isn't in backlog: backlog_why goes with a move there (radar status ${id} backlog --why "…")`);
      tickets.patch(c.db, id, { backlog_why: why, updated_at: nowMs() });
      event(c.db, c.actor, "updated", id, { changes: { backlog_why: [t.backlog_why ?? null, why] } });
    }
    // Closing a reviewed code ticket: what you changed on its branch since hand-back is something to learn from.
    if (wasReview && status === "done") captureCodeEdit(c.db, c.actor, getTicket(c.db, id) as Ticket);
    if (context !== undefined) {
      if (context === null || context === "") rmSync(contextPath(c.home, id), { force: true });
      else writeContext(c.home, t, String(context));
      event(c.db, c.actor, "context_updated", id, { chars: context ? String(context).length : 0 });
    }
    indexTicket(c, getTicket(c.db, id) as Ticket);
    return ticketView(c, getTicket(c.db, id) as Ticket);
  },
  delete(c, id) {
    const t = deleteTicket(c.db, c.actor, id);
    unindex(c.db, "ticket", `ticket:${id}`);
    rmSync(contextPath(c.home, id), { force: true });
    return t as unknown as Record_;
  },
};

// ------------------------------------------------------------------------------------------------------- relations

const relId = (r: { src: string; kind: string; dst: string }) => `${r.src}:${r.kind}:${r.dst}`;
const relation: Resource = {
  name: "relation",
  plural: "relations",
  doc: "A link between two tickets. `blocks` and `parent_of` are cycle-checked.",
  id: "<src>:<kind>:<dst>",
  columns: ["id", "src", "kind", "dst"],
  filters: { ticket: "relations touching this ticket" },
  why: { patch: "a relation is only its two ends and kind; delete it and create the one you want" },
  fields: {
    id: { type: "string", access: "ro", doc: "<src>:<kind>:<dst>" },
    src: { type: "ref", ref: "ticket", access: "create", required: true, doc: "for `blocks`: the ticket that must finish first" },
    kind: { type: "enum", access: "create", values: RELATIONS, required: true, doc: RELATIONS.join(", ") },
    dst: { type: "ref", ref: "ticket", access: "create", required: true, doc: "for `blocks`: the ticket that waits" },
    created_by: { type: "string", access: "ro", doc: "" },
    created_at: { type: "timestamp", access: "ro", doc: "" },
  },
  list(c, f) {
    const rows = (f.ticket ? relationsTouching(c.db, f.ticket) : relations.list(c.db, {}, { order: [["created_at", "asc"]] })) as Record_[];
    return rows.map((r) => ({ id: relId(r as never), ...r }));
  },
  get(c, id) {
    const [src, kind, dst] = id.split(":");
    const r = relations.get(c.db, { src: src ?? "", kind: kind ?? "", dst: dst ?? "" }) as Record_ | undefined;
    return r ? { id, ...r } : null;
  },
  create(c, i) {
    relate(c.db, c.actor, i.src as string, i.dst as string, i.kind as RelationKind);
    return this.get(c, relId(i as never)) as Record_;
  },
  delete(c, id) {
    const r = this.get(c, id);
    if (!r) throw new ResourceError(`no relation ${id}`);
    unrelate(c.db, c.actor, r.src as string, r.dst as string, r.kind as RelationKind);
    return r;
  },
};

// ----------------------------------------------------------------------------------------------------------- repos

const repoView = (c: Ctx, r: Repo): Record_ => {
  const slots = slotsOf(c.db, r.name);
  return {
    ...r,
    slots: {
      total: slots.length,
      free: slots.filter((s) => s.state === "free").length,
      leased: slots.filter((s) => s.state === "leased").length,
      broken: slots.filter((s) => s.state === "broken").length,
    },
    remotes: remotesOf(r.path),
  };
};

const repo: Resource = {
  name: "repo",
  plural: "repos",
  doc: "A clone Radar works in, with its checkout pool and how branches are fetched and published.",
  id: "<name>",
  columns: ["name", "pool_size", "base", "push_remote", "push_on", "path"],
  filters: {},
  fields: {
    name: { type: "string", access: "create", doc: "short id (defaults to the folder name); can't change" },
    path: { type: "string", access: "rw", required: true, doc: "your clone; changeable only while the repo has no slots" },
    pool_size: {
      type: "int",
      access: "rw",
      doc: "most checkouts at once, 1-32; a new slot is made when a ticket starts and every slot is busy (not ahead); lowering it trashes free slots above it",
    },
    base: { type: "string", access: "rw", doc: "branch new work starts from" },
    install: { type: "argv", access: "rw", nullable: true, doc: "dependency install, run when the lockfile changes" },
    lockfiles: { type: "list", access: "rw", doc: "files that make the dependency fingerprint" },
    trunk_push: {
      type: "enum",
      access: "rw",
      values: TRUNK_PUSH,
      doc: "whether the lead (or a worker whose ticket owns the trunk) may fast-forward a trunk to the remote after landing: fast-forward-after-land (default; a fast-forward only adds commits; a rewrite needs your yes), ask (only you push), or rewrite-with-lease (that, and the lead may also rebase a trunk or adopt a worker's rebase of it and force-push it with a lease, without asking). A worker never rewrites",
    },
    steps: {
      type: "json",
      access: "rw",
      doc: 'what readies each checkout beyond the install, and tears it down: {"setup": {"run": ["./scripts/radar-setup.sh"]}, "up": {"run": [...], "timeout": 300}, "health": {...}, "down": {...}} (radar repo step sets one; radar repo services <repo> compose sets up and down for a compose file)',
    },
    fetch: { type: "bool", access: "rw", doc: "fetch the base from fetch_remote before each ticket" },
    fetch_remote: { type: "string", access: "rw", doc: "remote to fetch from" },
    push_remote: { type: "string", access: "rw", nullable: true, doc: "remote to push ticket branches to; empty means never push" },
    push_on: { type: "enum", access: "rw", values: PUSH_ON, doc: "when to push: never, review (handed back) or done" },
    risk: {
      type: "enum",
      access: "rw",
      values: ["standard", "full"],
      doc: "full for a GMP or validated system: its tickets run at full risk, high effort at least",
    },
    branch_prefix: { type: "string", access: "rw", doc: "prefix for new tickets' branches" },
    land: {
      type: "enum",
      access: "rw",
      values: LANDS,
      doc: "how its tickets land unless the ticket, its epic or its stream says otherwise: pr (pushed, a pull request per ticket) or local (never pushed; radar land puts each on its base, and the person pushes when it's all in)",
    },
    land_by: {
      type: "enum",
      access: "rw",
      values: LAND_BY,
      doc: "who takes its local work once the review passes, unless its stream says otherwise: lead (default; assigned to the lead, who lands it on its trunk, so it stays off your inbox) or person (it waits in your inbox for you to land)",
    },
    ignore_checks: {
      type: "list",
      access: "rw",
      doc: 'CI checks you leave red on purpose (names; * matches anything): a PR follower starts no round, step-back or ask on them, and a PR red only on them reads as green. Set by the person, or the lead when the person asks (radar repo set <repo> --ignore_checks "nightly-audit,Deploy / *")',
    },
    slots: { type: "json", access: "ro", virtual: true, doc: "slot counts by state" },
    remotes: { type: "list", access: "ro", virtual: true, doc: "remotes the clone has (choices for fetch/push_remote)" },
    created_at: { type: "timestamp", access: "ro", doc: "" },
    updated_at: { type: "timestamp", access: "ro", nullable: true, doc: "" },
  },
  list: (c) => listRepos(c.db).map((r) => repoView(c, r)),
  get(c, id) {
    const r = findRepo(c.db, id);
    return r ? repoView(c, r) : null;
  },
  create: (c, i) => repoView(c, addRepo(pc(c), i as never)),
  patch(c, id, i) {
    const { repo: r, trashed } = updateRepo(pc(c), id, i as never);
    return { ...repoView(c, r), ...(trashed.length ? { trashed } : {}) };
  },
  delete(c, id) {
    const r = findRepo(c.db, id);
    if (!r) throw new ResourceError(`no repo ${id}`);
    const { trashed } = removeRepo(pc(c), id);
    return { ...r, trashed };
  },
};

// ----------------------------------------------------------------------------------------------------------- slots

const slotId = (s: { repo: string; idx: number }) => `${s.repo}/slot-${s.idx}`;
const parseSlot = (id: string) => {
  const m = /^(.+)\/slot-(\d+)$/.exec(id);
  if (!m) throw new ResourceError(`slot ids look like <repo>/slot-<n>, not ${id}`);
  return { repo: m[1] as string, idx: Number(m[2]) };
};

const slot: Resource = {
  name: "slot",
  plural: "slots",
  doc: "A reusable checkout in a repo's pool. Created on demand by leases, up to the repo's pool size.",
  id: "<repo>/slot-<n>",
  columns: ["id", "state", "ticket", "path"],
  filters: { repo: "repo name" },
  why: { create: "slots are made when a ticket needs one, up to the repo's pool_size; raise pool_size to allow more" },
  fields: {
    id: { type: "string", access: "ro", doc: "<repo>/slot-<n>" },
    repo: { type: "ref", ref: "repo", access: "ro", doc: "" },
    idx: { type: "int", access: "ro", doc: "" },
    path: { type: "string", access: "ro", doc: "the checkout" },
    state: {
      type: "enum",
      access: "rw",
      values: ["free", "leased", "broken"],
      doc: "patch to free to repair a broken slot once it's clean",
    },
    ticket: { type: "ref", ref: "ticket", access: "ro", nullable: true, doc: "lease holder" },
    deps_print: { type: "string", access: "ro", nullable: true, doc: "lockfile fingerprint of its last install" },
    broken_why: { type: "text", access: "ro", nullable: true, doc: "" },
    leased_at: { type: "timestamp", access: "ro", nullable: true, doc: "" },
    last_used_at: { type: "timestamp", access: "ro", nullable: true, doc: "" },
  },
  list: (c, f) => slotsOf(c.db, f.repo).map((s) => ({ id: slotId(s), ...s })),
  get(c, id) {
    const { repo: r, idx } = parseSlot(id);
    const s = slotsOf(c.db, r).find((x) => x.idx === idx);
    return s ? { id, ...s } : null;
  },
  patch(c, id, i) {
    const { repo: r, idx } = parseSlot(id);
    if (Object.keys(i).some((k) => k !== "state") || i.state !== "free")
      throw new ResourceError("a slot's state changes only through Radar, except `state: free` to repair a broken slot");
    const cur = this.get(c, id);
    if (cur?.state === "leased")
      throw new ResourceError(`${id} is leased to ${cur.ticket}; hand the ticket back instead (radar done ${cur.ticket})`);
    const s = repairSlot(pc(c), r, idx);
    return { id, ...s };
  },
  delete(c, id) {
    const { repo: r, idx } = parseSlot(id);
    const before = this.get(c, id);
    if (!before) throw new ResourceError(`no slot ${id}`);
    const trash = deleteSlot(pc(c), r, idx);
    return { ...before, trash };
  },
};

// ---------------------------------------------------------------------------------------------- events and workers

const eventRes: Resource = {
  name: "event",
  plural: "events",
  doc: "The append-only history of every change. Read-only by design: it's the audit trail.",
  id: "<seq>",
  columns: ["seq", "at", "actor", "kind", "ticket"],
  filters: {
    ticket: "ticket id",
    kind: "event kind (config_updated, pr_shepherd, status…)",
    actor: "any part of who did it (human:, via ui, agent:lead)",
    since: "how far back: 7d, 24h, 90m, or a date",
    limit: "how many (newest first, default 200); the other filters apply first, so old events are found",
  },
  why: {
    create: "events are written by the changes they record",
    patch: "the event log is append-only",
    delete: "the event log is append-only",
  },
  fields: {
    seq: { type: "int", access: "ro", doc: "" },
    at: { type: "timestamp", access: "ro", doc: "" },
    actor: { type: "string", access: "ro", doc: "human:<name>, agent:<worker>, conductor" },
    kind: { type: "string", access: "ro", doc: "" },
    ticket: { type: "ref", ref: "ticket", access: "ro", nullable: true, doc: "" },
    payload: { type: "json", access: "ro", doc: "what changed (field: [old, new] for updates)" },
  },
  list(c, f) {
    const ago = /^(\d+)([dhm])$/.exec(f.since ?? "");
    const since = ago
      ? nowMs() - Number(ago[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000 }[ago[2] as "d" | "h" | "m"]
      : parseWhen(f.since, "--since");
    const rows = searchEvents(c.db, {
      ticket: f.ticket ?? null,
      kind: f.kind ?? null,
      actor: f.actor ?? null,
      since,
      limit: Number(f.limit ?? 200),
    });
    return rows.map((e) => ({ ...e, payload: JSON.parse(e.payload) }));
  },
  get(c, id) {
    const e = events.get(c.db, Number(id));
    return e ? { ...e } : null;
  },
};

const worker: Resource = {
  name: "worker",
  plural: "workers",
  doc: "One row per claim that got a process: its tab, its checkout, how it ended.",
  id: "<ticket>:<epoch>",
  columns: ["id", "started_at", "ended_at", "outcome", "cwd"],
  filters: { ticket: "ticket id" },
  why: { create: "the conductor starts workers", patch: "set by the conductor and the worker", delete: "kept as history" },
  fields: {
    id: { type: "string", access: "ro", doc: "<ticket>:<epoch>" },
    ticket: { type: "ref", ref: "ticket", access: "ro", doc: "" },
    epoch: { type: "int", access: "ro", doc: "" },
    tab_id: { type: "string", access: "ro", nullable: true, doc: "Herdr tab" },
    pane_id: { type: "string", access: "ro", nullable: true, doc: "" },
    cwd: { type: "string", access: "ro", doc: "" },
    started_at: { type: "timestamp", access: "ro", doc: "" },
    ended_at: { type: "timestamp", access: "ro", nullable: true, doc: "" },
    outcome: { type: "string", access: "ro", nullable: true, doc: "" },
  },
  list(c, f) {
    const rows = (
      f.ticket
        ? workers.list(c.db, { ticket: f.ticket }, { order: [["started_at", "desc"]] })
        : workers.list(c.db, {}, { order: [["started_at", "desc"]], limit: 200 })
    ) as Record_[];
    return rows.map((w) => ({ id: `${w.ticket}:${w.epoch}`, ...w }));
  },
  get(c, id) {
    const [t, e] = id.split(":");
    const w = workers.get(c.db, { ticket: t ?? "", epoch: Number(e) }) as Record_ | undefined;
    return w ? { id, ...w } : null;
  },
};

// ---------------------------------------------------------------------------------------------------------- config

const config: Resource = {
  name: "config",
  plural: "config",
  doc: "Radar's settings (~/.radar/config.json). A single record with the id `config`.",
  id: "config",
  columns: Object.keys(DEFAULT_CONFIG),
  filters: {},
  why: { create: "there's one config; patch it", delete: "there's one config; patch it back" },
  fields: {
    maxWorkers: { type: "int", access: "rw", doc: "most workers at once, across all repos" },
    routes: {
      type: "json",
      access: "rw",
      doc: 'which model runs each role, best first, falling through when one is held: {"coder": ["claude:opus", "pi:openrouter/deepseek/deepseek-v4.1-flash"], "*": ["claude:sonnet"]}. * is every role not named. Empty: harness and models decide. radar models shows what this machine offers',
    },
    harness: {
      type: "enum",
      access: "rw",
      values: ["auto", ...harnessNames()],
      doc: "before routes: the one harness every role runs on (radar models lists them); auto: pi when installed. Prefer routes",
    },
    selfVoice: { type: "string", access: "rw", doc: "the voice Radar speaks in as itself (default radar)" },
    uiStyle: { type: "string", access: "rw", doc: "the style the web UI wears (radar style list)" },
    outputStyle: { type: "string", access: "rw", doc: "the style everything made for people to read wears (radar style list)" },
    uiPort: { type: "int", access: "rw", doc: "port for radar ui (127.0.0.1 only)" },
    hubPort: { type: "int", access: "rw", doc: "port radar hub listens on for worker machines (HTTPS, every interface)" },
    hubUrl: {
      type: "string",
      access: "rw",
      doc: "the URL join codes carry, https://<host>:<port> (empty: this machine's first network address)",
    },
    attribution: {
      type: "bool",
      access: "rw",
      doc: "let agents add AI attribution (Co-Authored-By, 'Generated with') to commits and PRs; default false",
    },
    workerMode: {
      type: "enum",
      access: "rw",
      values: ["headless", "interactive"],
      doc: "headless: runs to completion, steps shown in its tab; interactive: the agent's own UI",
    },
    models: {
      type: "json",
      access: "rw",
      doc: '{"claude": {"frontier": "opus", "small": "haiku"}, "pi": {"frontier": "anthropic/…", "small": "…"}}',
    },
    schedule: { type: "json", access: "rw", doc: '[{"job": "sleep", "everyHours": 24}]' },
    leaseMs: { type: "int", access: "rw", doc: "claim length without a heartbeat" },
    heartbeatMs: { type: "int", access: "rw", doc: "" },
    tickMs: { type: "int", access: "rw", doc: "how often the conductor checks the queue" },
    maxAttempts: { type: "int", access: "rw", doc: "failed starts before a ticket parks" },
    retryBaseMs: { type: "int", access: "rw", doc: "first retry delay; doubles each time" },
    tabGraceMs: { type: "int", access: "rw", doc: "how long a finished worker's tab stays open" },
    workspace: { type: "string", access: "rw", doc: "Herdr workspace name" },
    budget: {
      type: "json",
      access: "rw",
      doc: '{"minFreeGiB": 20, "minFreeInodePct": 5, "dockerMaxGB": 80, "dockerTargetGB": 60, "dockerMinFreeGB": 10}: free disk a checkout needs; Docker\'s use past which Radar prunes build cache and dangling images, down to the target; and the space Docker needs free, under which it prunes and starts no work in a checkout (dockerMaxGB 0: off)',
    },
    registries: {
      type: "json",
      access: "rw",
      doc: "private package registries and where their tokens come from (easier: radar registry add)",
    },
    mcpServers: {
      type: "json",
      access: "rw",
      doc: 'MCP servers you connected: [{"name": "notion", "url": "https://mcp.notion.com/mcp", "auth": "oauth"}] or {"name", "url", "secret": "VAULT_NAME"} or {"name", "command": ["npx", "-y", "…"]} (easier: radar mcp add)',
    },
    leadWake: {
      type: "enum",
      access: "rw",
      values: ["watch", "quiet"],
      doc: "the lead hears worker news with your next message and as each turn ends (a pi lead also wakes itself); watch: the conductor types one line into an idle lead's tab when it can't wake itself; quiet: never types",
    },
    leadWakeEveryMs: { type: "int", access: "rw", doc: "at most one line typed into the lead's tab per this many ms" },
    timeZone: {
      type: "string",
      access: "rw",
      doc: "your time zone when the system's is wrong: America/Vancouver, or an offset like -07:00 (empty: the system clock)",
    },
    prWatch: {
      type: "enum",
      access: "rw",
      values: ["watch", "off"],
      doc: "follow Radar's PRs, ones you hand it, and your review requests (needs gh logged in)",
    },
    prPowers: {
      type: "enum",
      access: "rw",
      values: ["push-reply", "push", "none"],
      doc: "what PR workers may do on their own PR: push and reply/resolve, push only, or nothing outward",
    },
    postReviews: {
      type: "bool",
      access: "rw",
      doc: "post Radar's reviews under your GitHub name (true) or keep them as drafts in your inbox (false)",
    },
    prPollMs: { type: "int", access: "rw", doc: "how often the conductor reads the PRs it follows" },
    prOpen: {
      type: "enum",
      access: "rw",
      values: ["ready", "draft", "off"],
      doc: "once the review gate passes: open the PR ready for review, as a draft, or not at all (it waits in your inbox)",
    },
    gate: {
      type: "enum",
      access: "rw",
      values: ["on", "off"],
      doc: "review a worker's code (two reviewers, every finding checked) before you see it",
    },
    gateScope: {
      type: "enum",
      access: "rw",
      values: ["branch", "since-last-pass"],
      doc: "what a review after the first reads: the whole change (branch), or only the commits since the last review, with its findings (since-last-pass); a rebased branch is read whole again",
    },
    stepBackSkip: {
      type: "list",
      access: "rw",
      doc: "PR labels that hold its step-back (e.g. blocked-upstream): while one is on, rounds run and no step-back fires; rounds count again from when it comes off",
    },
    serviceHours: {
      type: "json",
      access: "rw",
      doc: 'when services are read by default: {"days": [1,2,3,4,5], "from": 8, "to": 18} (Monday is 1; each service can have its own on the Services page)',
    },
    smallRunMinutes: {
      type: "int",
      access: "rw",
      doc: "how long a run on a small model may last before Radar stops it and moves the ticket to a frontier model; 0: no limit",
    },
    workerIdleMinutes: {
      type: "int",
      access: "rw",
      doc: "minutes a worker's agent may go silent (no output, no tool call) before Radar stops it; a tool call in flight doesn't count; 0: never",
    },
    workerToolMinutes: {
      type: "int",
      access: "rw",
      doc: "minutes one tool call (a build, a test suite) may run before Radar stops the worker; 0: never",
    },
    agentGithubToken: {
      type: "string",
      access: "rw",
      doc: "the vault secret with a read-only GitHub token (fine-grained) that agents' gh and git use instead of your login; empty: none",
    },
    agentEnvPass: {
      type: "list",
      access: "rw",
      doc: "environment variables agents get besides the safe ones (agents never get a copy of your shell's environment), e.g. MY_TOOL_HOME",
    },
    failedTabGraceMs: { type: "int", access: "rw", doc: "how long a failed worker's tab stays open, so you can read what went wrong" },
    forges: {
      type: "json",
      access: "rw",
      doc: 'git hosts besides github.com (easier: the Git hosts page, or radar forge add): [{"host": "git.home.lan", "kind": "forgejo", "secret": "FORGEJO_TOKEN"}]',
    },
    hookPort: {
      type: "int",
      access: "rw",
      doc: "where git hosts send webhooks (plain HTTP, signed per host; the conductor listens once one is set up); 0: off",
    },
    nodeLogDays: { type: "int", access: "rw", doc: "on a worker machine: days it keeps its runs' logs" },
    prShepherd: {
      type: "enum",
      access: "rw",
      values: ["on", "off"],
      doc: "whether PRs Radar opens or adopts start shepherded (rounds when they need work) or only watched; review requests are prReviews; each PR has its own switch (radar pr shepherd on|off)",
    },
    prShepherdOn: {
      type: "list",
      access: "rw",
      doc: "what starts a round on a shepherded PR, one or more of: reviews (unresolved threads, requested changes), checks (failing CI), conflicts (merge conflicts, behind a base that must be up to date). Other findings are shown, and nothing is spent on them. Each PR may have its own list (radar pr shepherd on <pr> --on …)",
    },
    prUnreviewed: {
      type: "enum",
      access: "rw",
      values: ["request", "off"],
      doc: "request: on a PR someone else opens (after this is switched on) that no person is reviewing, Radar requests your review, so one is drafted for you (prReviews); apps and teams don't count as a person; off, only by hand (radar pr request-review)",
    },
    prReviews: {
      type: "enum",
      access: "rw",
      values: ["draft", "off"],
      doc: "whether PRs that ask for your review start shepherded: draft, a reviewer drafts a review for you (postReviews decides whether it posts); off, only read and shown. Each PR keeps its own switch (radar pr shepherd)",
    },
    autonomy: {
      type: "int",
      access: "rw",
      doc: "how far Radar drives General's work, and every stream's without a level of its own: 0 off (only you queue), 1 ask (the lead's batches wait for your yes), 2 queue (default: the lead queues its planned work). 3 and 4 aren't built yet. The lead changes it with radar stream set general --autonomy N --why",
    },
    autonomyMax: {
      type: "int",
      access: "rw",
      doc: "the ceiling on every stream's level unless the stream has its own, 0-4 (default 3). Only you change it",
    },
    autonomyPinned: {
      type: "bool",
      access: "rw",
      doc: "General's level is yours: the lead may lower it, not raise it (setting the level yourself pins it). Only you change it",
    },
    generalHold: {
      type: "json",
      access: "ro",
      nullable: true,
      doc: 'General\'s hold, {why, since, until}: set with radar stream hold general --why "…", ended with radar stream resume general',
    },
  },
  list: (c) => [{ id: "config", ...loadConfig(c.home) }],
  get: (c, id) => (id === "config" ? { id, ...loadConfig(c.home) } : null),
  patch(c, id, i) {
    if (id !== "config") throw new ResourceError("the config's id is `config`");
    // General's autonomy, the ceiling and the pin: who may change which is a rule (src/tasks/autonomy.ts), and each
    // change is an autonomy_set event. The lead says why with radar stream set general --autonomy N --why "…".
    const { autonomy, autonomyMax, autonomyPinned, ...plain } = i;
    if (autonomy !== undefined || autonomyMax !== undefined || autonomyPinned !== undefined) {
      try {
        setAutonomy({ ...c, cfg: { ...loadConfig(c.home) } }, c.actor, null, {
          ...(autonomy !== undefined ? { level: autonomy as number } : {}),
          ...(autonomyMax !== undefined ? { max: autonomyMax as number } : {}),
          ...(autonomyPinned !== undefined ? { pin: autonomyPinned as boolean } : {}),
        });
      } catch (e) {
        if (e instanceof StreamError && /say why/.test(e.message))
          throw new ResourceError(`${e.message}: radar stream set general --autonomy N --why "…"`);
        throw e;
      }
      if (!Object.keys(plain).length) return { id, ...loadConfig(c.home) };
    }
    const { config: next, changes } = patchConfig(c.home, plain as Partial<Config>);
    if (Object.keys(changes).length) event(c.db, c.actor, "config_updated", null, { changes });
    c.log.info(
      "config.update",
      Object.entries(changes)
        .map(([k, [a, b]]) => `${k} ${JSON.stringify(a)} -> ${JSON.stringify(b)}`)
        .join(", ") || "no change",
    );
    return { id, ...next };
  },
};

// ------------------------------------------------------------------------------------------------------------- prs

/** The repo's home page on its git host: the PR's URL up to owner/name, whichever host it is. Null when the URL isn't
 *  known yet or doesn't name the repo. */
const repoHome = (r: Pick<PrRow, "owner" | "name" | "url">): string | null => {
  const slug = `/${r.owner}/${r.name}`;
  const at = r.url.toLowerCase().indexOf(`${slug}/`.toLowerCase());
  return at < 0 ? null : r.url.slice(0, at + slug.length);
};

const prView = (c: Pick<Ctx, "db" | "cfg">, r: PrRow) => {
  const s = prStatus(r);
  const hold = prHold(c.db, c.cfg, r);
  return {
    id: r.key,
    key: r.key,
    number: r.number,
    kind: r.kind,
    repo: r.repo,
    repo_url: repoHome(r),
    ticket: r.ticket,
    title: s?.snap.title ?? r.title,
    url: r.url,
    state: r.state,
    shepherd: Boolean(r.shepherd),
    shepherd_on: r.shepherd_on ? (JSON.parse(r.shepherd_on) as string[]) : null,
    waiting: heldWaiting(hold, s ? s.waiting : "not read yet"),
    awaits: s?.awaits?.on ?? null,
    rereview: s?.rereview ?? [],
    hold,
    to_fix: s?.items.length ?? 0,
    unworked: s?.unworked?.length ?? 0,
    stage: s ? prStage(s.snap) : "other",
    can_merge: s ? canMerge(s.snap) : false,
    optional_failing: s ? optionalFailing(s.snap) : [],
    review_requested: s?.asked ?? false,
    head_ref: r.head_ref,
    base_ref: r.base_ref,
    draft: s?.snap.isDraft ?? null,
    author: s?.snap.author ?? null,
    read_at: s?.readAt ?? null,
    updated_at: r.updated_at,
  };
};

const pr: Resource = {
  name: "pr",
  plural: "prs",
  doc: "A pull request Radar follows: its own, one you handed it, or one where your review is requested. `shepherd` says whether Radar spends workers on it.",
  id: "owner/repo#n",
  columns: ["id", "shepherd", "kind", "stage", "ticket", "waiting", "title"],
  filters: {
    state: "open (default) or all",
    kind: "ours or review",
    shepherd: "true or false",
    repo: "repo name",
    stage: PR_STAGES.join(", "),
    review_requested: "true: only PRs asking for your review now",
    can_merge: "true: only PRs the git host would merge now",
  },
  why: { create: "Radar follows its own PRs by itself; hand it another with radar pr adopt", delete: "radar pr drop stops following one" },
  fields: {
    id: { type: "string", access: "ro", doc: "owner/repo#n" },
    shepherd: {
      type: "bool",
      access: "rw",
      doc: "true: Radar works on it (a round whenever it needs work, a review when yours is requested) until it's merged and the base build of its merge is green; false: it's only read and shown, a queued round or step-back goes back to the backlog, and its ticket closes when its work is handed back. New PRs start at the prShepherd setting",
    },
    shepherd_on: {
      type: "list",
      access: "rw",
      nullable: true,
      doc: "what starts a round on it: one or more of reviews, checks, conflicts, behind; empty: the prShepherdOn setting. Findings of other kinds are shown, and nothing is spent on them",
    },
    kind: {
      type: "enum",
      access: "ro",
      values: ["ours", "review"],
      doc: "ours: Radar shepherds it to merge; review: your review was requested",
    },
    number: { type: "int", access: "ro", doc: "its number on the git host" },
    repo: { type: "ref", ref: "repo", access: "ro", nullable: true, doc: "" },
    repo_url: { type: "string", access: "ro", virtual: true, nullable: true, doc: "the repo's home page on its git host" },
    ticket: { type: "ref", ref: "ticket", access: "ro", nullable: true, doc: "the ticket its rounds or review run on" },
    title: { type: "string", access: "ro", doc: "" },
    url: { type: "string", access: "ro", doc: "" },
    state: { type: "string", access: "ro", doc: "OPEN, MERGED or CLOSED" },
    waiting: {
      type: "string",
      access: "ro",
      virtual: true,
      doc: "what it waits on, as of Radar's last read; a hold that stops its rounds is named first",
    },
    awaits: {
      type: "enum",
      access: "ro",
      virtual: true,
      nullable: true,
      values: ["rereview", "merge-queue"],
      doc: "settled, waiting only on this: rereview, people looking again at changes they requested, every one addressed; merge-queue, its base's merge queue. Null otherwise",
    },
    rereview: {
      type: "json",
      access: "ro",
      virtual: true,
      doc: "reviewers whose requested changes are all addressed: [{reviewer, requested}]; requested: their review is requested again (by Radar once, prRerequest, or by anyone)",
    },
    hold: {
      type: "json",
      access: "ro",
      virtual: true,
      nullable: true,
      doc: "the hold on the stream its work is in: {stream, why, since, until, all, by, stops, line}; stops: held with --all, so its rounds don't start",
    },
    to_fix: { type: "int", access: "ro", virtual: true, doc: "things a round would fix" },
    unworked: {
      type: "int",
      access: "ro",
      virtual: true,
      doc: "findings of kinds that don't start rounds on it (shepherd_on): shown, and nothing is spent on them",
    },
    stage: {
      type: "enum",
      access: "ro",
      virtual: true,
      values: [...PR_STAGES],
      doc: "where it stands, as of Radar's last read: ready (approved, required checks passed, mergeable, nothing open), approved_blocked (approved, but a required check fails, it conflicts, or a branch rule blocks it), feedback (changes requested or an unresolved review thread), needs_review (required checks passed and mergeable, nothing open, no approval yet), other (the rest: failing or conflicting without an approval, a draft, checks still running)",
    },
    can_merge: {
      type: "bool",
      access: "ro",
      virtual: true,
      doc: "the git host would merge it now, as of Radar's last read: approved, required checks passed, no conflict, no branch rule in the way. A review thread may still be open",
    },
    optional_failing: { type: "list", access: "ro", virtual: true, doc: "failing checks its base doesn't require" },
    review_requested: {
      type: "bool",
      access: "ro",
      virtual: true,
      doc: "your review is requested on it, by name, as of Radar's last read (the request goes once you review)",
    },
    head_ref: { type: "string", access: "ro", nullable: true, doc: "" },
    base_ref: { type: "string", access: "ro", nullable: true, doc: "" },
    updated_at: { type: "timestamp", access: "ro", doc: "" },
  },
  list(c, f) {
    return listPrs(c.db, { open: f.state !== "all" })
      .filter(
        (r) =>
          (!f.kind || r.kind === f.kind) &&
          (!f.repo || r.repo === f.repo) &&
          (!f.stage || prView(c, r).stage === f.stage) &&
          (f.review_requested === undefined || prView(c, r).review_requested === /^(true|1|on)$/i.test(f.review_requested)) &&
          (f.can_merge === undefined || prView(c, r).can_merge === /^(true|1|on)$/i.test(f.can_merge)) &&
          (f.shepherd === undefined || Boolean(r.shepherd) === /^(true|1|on)$/i.test(f.shepherd)),
      )
      .map((r) => prView(c, r));
  },
  get(c, id) {
    const r = getPr(c.db, id);
    return r ? prView(c, r) : null;
  },
  patch(c, id, i) {
    if (Object.keys(i).some((k) => k !== "shepherd" && k !== "shepherd_on"))
      throw new ResourceError("only shepherd (true or false) and shepherd_on (reviews, checks, conflicts, behind) change on a PR");
    try {
      if ("shepherd_on" in i) {
        const on = i.shepherd_on as string[] | null;
        setShepherdOn(c.db, c.actor, on?.length ? on : null, { keys: [id] });
      }
      if ("shepherd" in i) setShepherd(c.db, c.actor, Boolean(i.shepherd), { keys: [id] });
    } catch (e) {
      if (e instanceof PrError) throw new ResourceError(e.message);
      throw e;
    }
    return prView(c, getPr(c.db, id) as PrRow);
  },
};

// -------------------------------------------------------------------------------------------------------- machines

const machine: Resource = {
  name: "machine",
  plural: "machines",
  doc: "Where workers run. `local` is this machine; worker machines join with radar node (Add a worker machine).",
  id: "<name>",
  columns: ["name", "kind", "enabled", "max_workers", "cpus", "ram_gb", "labels"],
  filters: {},
  why: {
    create: "a worker machine joins with a code: radar machine add <name> (or the Machines page), then radar node join on it",
    delete: "radar machine remove <name> (local is this machine)",
  },
  fields: {
    name: { type: "string", access: "ro", doc: "local is this machine" },
    kind: { type: "enum", access: "ro", values: ["local", "node"], doc: "local, or a worker machine running radar node" },
    host: { type: "string", access: "ro", nullable: true, doc: "how the lead reaches a worker machine" },
    enabled: { type: "bool", access: "rw", doc: "off: nothing new starts on it (running work finishes)" },
    max_workers: { type: "int", access: "rw", nullable: true, doc: "most workers at once on this machine; empty: the global maxWorkers" },
    cpus: { type: "int", access: "rw", nullable: true, doc: "CPU cores (detected for local)" },
    ram_gb: { type: "int", access: "rw", nullable: true, doc: "memory in GB (detected for local)" },
    vram_gb: { type: "int", access: "rw", nullable: true, doc: "GPU memory in GB, for local models (Apple silicon shares RAM)" },
    gpu: { type: "string", access: "rw", nullable: true, doc: "the GPU, as you'd describe it" },
    labels: {
      type: "list",
      access: "rw",
      doc: "what it has, e.g. docker,gpu,postgres; a ticket labelled needs:<label> runs only where it is",
    },
    notes: { type: "text", access: "rw", doc: "anything worth knowing about it" },
    repos: {
      type: "json",
      access: "rw",
      doc: 'a worker machine\'s own settings per repo: its pool size, and checkout steps of its own: {"web": {"pool_size": 3, "steps": {"up": {"run": ["podman", "compose", "up", "-d"]}}}}',
    },
    online: { type: "bool", access: "ro", doc: "a worker machine heard from in the last two minutes (this one always is)" },
    version: { type: "string", access: "ro", nullable: true, doc: "the Radar version a worker machine last reported" },
    refused: { type: "string", access: "ro", nullable: true, doc: "why the hub gives it no work (another Radar version), if it doesn't" },
    created_at: { type: "timestamp", access: "ro", doc: "" },
    updated_at: { type: "timestamp", access: "ro", doc: "" },
  },
  list: (c) => listMachines(c.db).map((m) => ({ id: m.name, ...m })),
  get(c, id) {
    const m = getMachine(c.db, id);
    return m ? { id: m.name, ...m } : null;
  },
  patch(c, id, i) {
    try {
      // A worker machine's per-repo settings, each repo as `radar machine set` would set it.
      const { repos, ...rest } = i as MachinePatch & { repos?: Record<string, MachineRepo> };
      if (repos !== undefined) {
        if (!repos || typeof repos !== "object" || Array.isArray(repos))
          throw new MachineError('repos is {"<repo>": {"pool_size": n, "steps": {…}}}');
        const before = getMachine(c.db, id)?.repos ?? {};
        for (const name of new Set([...Object.keys(before), ...Object.keys(repos)])) {
          const want = repos[name];
          setMachineRepo(c.db, c.actor, id, name, { pool_size: want?.pool_size ?? null, steps: want?.steps ?? null });
        }
      }
      const m = Object.keys(rest).length ? patchMachine(c.db, c.actor, id, rest) : (getMachine(c.db, id) as Machine);
      return { id: m.name, ...m };
    } catch (e) {
      if (e instanceof MachineError) throw new ResourceError(e.message);
      throw e;
    }
  },
};

// --------------------------------------------------------------------------------------------------------- streams

const streamView = (s: Stream, cfg?: Config) => {
  const a = cfg ? autonomyOf(cfg, s) : null;
  return {
    id: s.name,
    ...s,
    ...(a ? { level: a.effective, level_name: LEVELS[a.effective], ceiling: a.max } : {}),
    held: holdText(s) || null,
  };
};
const streamInput = (i: Record_): StreamInput => {
  const out: StreamInput = {};
  for (const k of [
    "title",
    "match",
    "reserve",
    "checkouts",
    "lend",
    "cap",
    "priority",
    "land",
    "land_by",
    "default_base",
    "on_demand",
  ] as const)
    if (k in i) (out as Record<string, unknown>)[k] = i[k] === "" ? null : i[k];
  for (const k of ["goal", "milestone", "done_when"] as const) if (k in i) out[k] = i[k] === null ? "" : String(i[k]);
  return out;
};
/** Autonomy goes through setAutonomy (who may set what, one event per field), the rest through patchStream. */
const autonomyInput = (c: Ctx, name: string, i: Record_) => {
  const level = i.autonomy as number | undefined;
  const max = i.autonomy_max as number | undefined;
  const pin = i.pinned as boolean | undefined;
  if (level === undefined && max === undefined && pin === undefined) return;
  if (level === null || max === null)
    throw new ResourceError("a stream's autonomy and ceiling are set, not cleared: give a level, 0-2 (the ceiling 0-4)");
  setAutonomy(c, c.actor, name, {
    ...(level !== undefined ? { level } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(pin !== undefined ? { pin } : {}),
    why: i.why as string | undefined,
  });
};

const stream: Resource = {
  name: "stream",
  plural: "streams",
  doc: "A workstream: a named group of work with workers and checkouts set aside for it. Everything no stream matches is General.",
  id: "<name>",
  columns: ["name", "reserve", "cap", "lend", "checkouts", "match"],
  filters: {},
  fields: {
    name: { type: "string", access: "create", required: true, doc: "a-z, 0-9 and - (max 24); can't change" },
    title: { type: "string", access: "rw", doc: "what it's for, in a few words" },
    match: {
      type: "json",
      access: "rw",
      doc: 'which tickets are in it, by any of: {"bases": ["radar/catalog--trunk"], "epics": ["rd-…"], "repos": ["my-app"], "titles": ["Design system"]} (titles are case-insensitive regexes). A stream:<name> label always matches',
    },
    reserve: {
      type: "int",
      access: "rw",
      doc: "workers only its tickets may use (idle when it has nothing ready, unless it lends); the reserves leave General at least one",
    },
    checkouts: {
      type: "json",
      access: "rw",
      doc: 'checkouts in a repo only its tickets may lease: {"my-app": 1}; each repo keeps at least one for General',
    },
    lend: {
      type: "bool",
      access: "rw",
      doc: "when it has nothing ready, other work may use its idle workers and checkouts; a borrowed one comes back when that run ends",
    },
    cap: {
      type: "int",
      access: "rw",
      nullable: true,
      doc: "the most workers it uses at once, reserve included (empty: no cap but maxWorkers)",
    },
    priority: { type: "int", access: "rw", doc: "when streams compete for General's workers, the higher starts first (default 0)" },
    land: {
      type: "enum",
      access: "rw",
      values: LANDS,
      nullable: true,
      doc: "how its tickets land unless the ticket or its epic says: pr or local (empty: the repo's)",
    },
    land_by: {
      type: "enum",
      access: "rw",
      values: LAND_BY,
      nullable: true,
      doc: "who takes its local work once the review passes: lead (lands it on its trunk) or person (waits in your inbox). Empty: the repo's",
    },
    default_base: {
      type: "string",
      access: "rw",
      nullable: true,
      doc: "the branch a ticket filed into it without a base of its own starts from (its trunk), whichever way it joins: --stream, a match, a plan pass, a follow-up. Taken once, when it's filed or put in the stream by hand before it starts. Empty: the repo's",
    },
    on_demand: {
      type: "bool",
      access: "rw",
      doc: "it runs work as it arrives (review requests, say) and has none of its own to plan: never reported starved, never given a plan pass",
    },
    goal: { type: "string", access: "rw", doc: "what it's for, in one line (shown in the lead's briefing)" },
    milestone: {
      type: "string",
      access: "rw",
      doc: "the next checkable step toward the goal; one not met is a reason to be working, so a stream with nothing going is news",
    },
    done_when: { type: "string", access: "rw", doc: "how anyone can tell the milestone is met" },
    autonomy: {
      type: "int",
      access: "rw",
      nullable: true,
      doc: "how far Radar drives its work without asking: 0 off (only the person queues), 1 ask (the lead's batches wait for the person's yes), 2 queue (the lead queues its planned work). 3 and 4 aren't built yet. Empty: the config's autonomy. The lead sets it at or below the ceiling, with a why; a level the person sets is pinned",
    },
    autonomy_max: {
      type: "int",
      access: "rw",
      nullable: true,
      doc: "the person's ceiling on its level, 0-4 (empty: the config's autonomyMax). Only the person sets it",
    },
    pinned: { type: "bool", access: "rw", doc: "the person set the level: the lead may lower it, not raise it. Only the person sets it" },
    why: {
      type: "text",
      access: "rw",
      virtual: true,
      doc: "why the autonomy changes (the lead must say); recorded with the autonomy_set event",
    },
    level: { type: "int", access: "ro", virtual: true, doc: "the level that applies: its autonomy, never above its ceiling" },
    held: {
      type: "string",
      access: "ro",
      virtual: true,
      nullable: true,
      doc: "held since when, why and until when (radar stream hold|resume); a held stream starts no new work, and with --all nothing at all",
    },
    held_why: { type: "text", access: "ro", nullable: true, doc: "" },
    held_since: { type: "timestamp", access: "ro", nullable: true, doc: "" },
    held_until: { type: "timestamp", access: "ro", nullable: true, doc: "" },
    held_all: {
      type: "bool",
      access: "ro",
      doc: "the hold stops everything, rounds on its open PRs included (--all); false: new work only",
    },
    held_by: { type: "string", access: "ro", nullable: true, doc: "who held it" },
    warnings: {
      type: "list",
      access: "ro",
      virtual: true,
      doc: "settings that won't do what they look like (a reserve with no checkouts in the repos it works in)",
    },
    created_at: { type: "timestamp", access: "ro", doc: "" },
    updated_at: { type: "timestamp", access: "ro", doc: "" },
  },
  list: (c) => listStreams(c.db).map((s) => streamView(s, c.cfg)),
  get(c, id) {
    const s = getStream(c.db, id);
    return s ? { ...streamView(s, c.cfg), warnings: streamWarnings(c.db, s) } : null;
  },
  create(c, i) {
    const { stream: s, warnings } = createStream(c.db, c.actor, c.cfg.maxWorkers, String(i.name), streamInput(i));
    autonomyInput(c, s.name, i);
    return { ...streamView(getStream(c.db, s.name) as Stream, c.cfg), warnings };
  },
  patch(c, id, i) {
    const rest = streamInput(i);
    const { stream: s, warnings } = Object.keys(rest).length
      ? patchStream(c.db, c.actor, c.cfg.maxWorkers, id, rest)
      : { stream: getStream(c.db, id) as Stream, warnings: [] };
    autonomyInput(c, s.name, i);
    return { ...streamView(getStream(c.db, id) as Stream, c.cfg), warnings };
  },
  delete: (c, id) => streamView(deleteStream(c.db, c.actor, id)),
};

// -------------------------------------------------------------------------------------------------------- registry

export const RESOURCES: Resource[] = [
  ticket,
  ask,
  relation,
  repo,
  stream,
  pr,
  machine,
  slot,
  note,
  belief,
  rule,
  journal,
  source,
  commitment,
  voice,
  draft,
  edit,
  eventRes,
  worker,
  config,
];

/** The resource whose ids `id` has the shape of, by the prefixes each declares in its `id` (`ask-xxxxxx`,
 *  `d-…, r-…, x-…`), or null. */
export function resourceForId(id: string): Resource | null {
  const prefix = /^([a-z]+)-[a-z0-9]{6}$/.exec(id)?.[1];
  if (!prefix) return null;
  return RESOURCES.find((r) => [...r.id.matchAll(/\b([a-z]+)-(?:x{6}|…)/g)].some((m) => m[1] === prefix)) ?? null;
}

export function resource(name: string): Resource {
  const r = RESOURCES.find((x) => x.name === name || x.plural === name);
  if (!r) throw new ResourceError(`no resource ${name} (${RESOURCES.map((x) => x.name).join(", ")})`);
  return r;
}

/** The operations a resource supports, and why the others aren't offered. */
export function operations(r: Resource): Record<"list" | "get" | "create" | "patch" | "delete", true | string> {
  const op = (k: "create" | "patch" | "delete") => (r[k] ? true : (r.why?.[k] ?? "not supported"));
  return { list: true, get: true, create: op("create"), patch: op("patch"), delete: op("delete") };
}

/** Runs one operation with validated input. The single entry point for the CLI and the HTTP API. */
export function perform(
  c: Ctx,
  name: string,
  op: "list" | "get" | "create" | "patch" | "delete",
  o: { id?: string; input?: Record_; append?: Record<string, string>; filter?: Record<string, string> } = {},
): Record_ | Record_[] {
  const r = resource(name);
  const need = () => {
    if (!o.id) throw new ResourceError(`${op} ${r.name} needs an id (${r.id})`);
    return o.id;
  };
  try {
    switch (op) {
      case "list":
        return r.list(c, o.filter ?? {});
      case "get": {
        const v = r.get(c, need());
        if (!v) throw new ResourceError(`no ${r.name} ${o.id}`);
        return withModules(c, r, v);
      }
      case "create": {
        if (!r.create) throw new ResourceError(`can't create a ${r.name}: ${operations(r).create}`);
        const create = r.create.bind(r);
        const { own, mods } = splitInput(c, r, prepareInput(r, "create", o.input ?? {}), null);
        if (!mods.length) return withModules(c, r, create(c, own));
        // What a module stores goes in with the record, or neither does.
        return tx(c.db, () => {
          const made = create(c, own);
          for (const [m, values] of mods) m.apply(c, String(made.id ?? made.name), values);
          return withModules(c, r, made);
        });
      }
      case "patch": {
        if (!r.patch) throw new ResourceError(`can't patch a ${r.name}: ${operations(r).patch}`);
        const patch = r.patch.bind(r);
        // All of it or none: a refused field leaves the fields given with it unchanged too. An append reads the field
        // in the same transaction, so nothing written meanwhile is lost.
        return tx(c.db, () => {
          const cur = r.get(c, need());
          if (!cur) throw new ResourceError(`no ${r.name} ${o.id}`);
          const input = prepareInput(r, "patch", { ...(o.input ?? {}), ...appended(r, cur, o.input ?? {}, o.append ?? {}) });
          if (!Object.keys(input).length) throw new ResourceError("nothing to change: pass --<field> <value> or --append-<field> <text>");
          const { own, mods } = splitInput(c, r, input, need());
          const changed = Object.keys(own).length ? patch(c, need(), own) : cur;
          for (const [m, values] of mods) m.apply(c, need(), values);
          return withModules(c, r, changed);
        });
      }
      case "delete":
        if (!r.delete) throw new ResourceError(`can't delete a ${r.name}: ${operations(r).delete}`);
        return r.delete(c, need());
    }
  } catch (e) {
    const none = op === "patch" ? " (nothing was changed)" : "";
    if (
      e instanceof TicketError ||
      e instanceof PoolError ||
      e instanceof ConfigError ||
      e instanceof MemoryError ||
      e instanceof StreamError ||
      e instanceof ResourceError
    )
      throw new ResourceError(`${e.message}${none}`);
    throw e;
  }
}
