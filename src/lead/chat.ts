// Talking to Radar from the web UI (the Radar panel: packages/web/src/components/RadarPanel.tsx). The person's message
// goes into Radar's own tab as if they had typed it there, and Radar's side of the conversation is read back from the
// session log its harness writes.
//
// Sending goes through deliverToLead (src/lead/deliver.ts), like every line Radar types into the lead's tab, over the
// same pane I/O (LeadIO: Herdr in production, a fake in tests): a message is typed only while the tab is at rest (not
// working, not waiting on a question in the tab), its input box empty and still, and it counts as typed once the turn
// is seen to start. Otherwise it waits, queued, and goes in as soon as that's true, oldest first.
// Each message is an event (`lead_message`, then `lead_message_typed` or `lead_message_dropped`), so the queue
// survives a restart of the UI, and the panel and Activity show where each one is. Only the UI's own process types
// queued messages (LeadLine.deliver, from its tick): with the UI stopped they wait for it.
//
// What may be typed is policy (typedProblem, src/policy/policy.ts): only the person's words, never a slash command or
// a shell line, with control characters taken out first (cleanTyped). Whatever Radar then does on the message goes
// through the same hooks as anything typed in its tab: the prompt hook, and the policy engine on every tool call.
//
// Reading asks the lead's harness adapter where its conversation is (sessionLog.file) and what each line says
// (sessionLog.parts), and folds it (SessionFold): what the person and Radar said in full, each tool call as one line
// with its input and result behind it, and the notes Radar's own code put in the conversation. The fold is
// incremental: each read takes only the lines added since the last. A harness whose adapter declares no session log
// (Grok Build today) leaves the panel with the messages it sent, and the panel says why.
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { type Db, event } from "../data/db.ts";
import { lastLeadSwitch, leadMarker, leadMessageEvents } from "../data/queries/lead.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import type { SessionPart } from "../harness/harness.ts";
import { RADAR_TOOL } from "../harness/kit.ts";
import { adapterOf, harnessLabel, installed } from "../harness/registry.ts";
import { routesFor } from "../harness/routes.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";
import { typedProblem } from "../policy/policy.ts";
import { loadRole } from "../roles/roles.ts";
import { currentLeadHarness, DeliverState, deliverToLead, hasDraft, type LeadIO, type LeadPane, tuiOf } from "./deliver.ts";
import { newestSession, Tail } from "./fallback.ts";

/** A transcript line's ISO timestamp in ms, or null when it has none (or it doesn't parse). */
function whenOf(v: unknown): number | null {
  if (typeof v !== "string") return null;
  try {
    return Temporal.Instant.from(v).epochMilliseconds;
  } catch {
    return null;
  }
}

export class LeadChatError extends Error {
  override name = "LeadChatError";
}

// ------------------------------------------------------------------------------------------------- what's sent
export type LeadMessage = {
  id: string;
  at: number;
  by: string;
  text: string;
  /** queued: waiting for Radar to be at rest; typed: in its tab; dropped: taken back before it went in. */
  state: "queued" | "typed" | "dropped";
  typedAt: number | null;
  /** Why it waited (when it was queued), or why it was dropped. */
  why: string | null;
};

/** The person's text as words only: no escape sequences or control characters (which a terminal would read as keys),
 *  tabs as spaces, Windows line ends as plain ones. */
export const cleanTyped = (s: string): string =>
  s
    .replace(/\r\n?/g, "\n")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[\]P^_X][\s\S]*?(?:\x07|\x1b\\|$)/g, "")
    .replace(/\t/g, "  ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "")
    .trim();

/** The messages sent from the UI in the last `days` days, oldest first, with where each one is now. */
export function leadMessages(db: Db, o: { days?: number; now?: number } = {}): LeadMessage[] {
  const since = (o.now ?? nowMs()) - (o.days ?? 7) * 86_400_000;
  const rows = leadMessageEvents(db, since);
  const byId = new Map<string, LeadMessage>();
  for (const r of rows) {
    const p = JSON.parse(r.payload) as { id?: string; text?: string; why?: string };
    if (!p.id) continue;
    if (r.kind === "lead_message")
      byId.set(p.id, { id: p.id, at: r.at, by: r.actor, text: String(p.text ?? ""), state: "queued", typedAt: null, why: null });
    const m = byId.get(p.id);
    if (m?.state !== "queued") continue;
    if (r.kind === "lead_message_typed") {
      m.state = "typed";
      m.typedAt = r.at;
    }
    if (r.kind === "lead_message_dropped") {
      m.state = "dropped";
      m.why = p.why ?? null;
    }
  }
  return [...byId.values()];
}

/** Where Radar's tab is, as the panel shows it. idle: a message goes straight in; working: it waits for the turn to
 *  end; waiting: the tab waits on an answer only the person gives there (a permission prompt), so nothing is typed;
 *  no-tab: no Radar tab is open; unknown: this process can't see the tabs (Herdr isn't reachable). */
export type LeadState = "idle" | "working" | "waiting" | "no-tab" | "unknown";

export type LeadStatus = {
  state: LeadState;
  /** What Herdr calls the agent's state, as it said it. */
  agent: string | null;
  pane: string | null;
  /** Something is typed in its input box (the person's draft, or a menu waiting for a choice). */
  draft: boolean;
  queued: number;
  /** One sentence: where a message sent now goes, and when. */
  says: string;
};

type Look = { pane: LeadPane | null; state: LeadState; draft: boolean; still: boolean; why?: string };

/** After typing, how long before the next queued message may go: the agent's state takes a moment to turn to working. */
const AFTER_TYPING_MS = 4_000;

/** Types the person's messages into Radar's tab, or queues them until it's at rest. One per process (the UI's). */
export class LeadLine {
  private lastScreen: string | null = null;
  private lastTyped = 0;
  private cached: { at: number; status: LeadStatus } | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly c: { db: Db; log: Logger };
  private readonly io: LeadIO | null;
  private readonly pause: (ms: number) => Promise<void>;
  private readonly state = new DeliverState();
  /** `io`: Herdr in production, a fake in tests; null when this process can't reach the tabs. `pause`: how a send
   *  waits to see the screen hold still (tests pass one that doesn't wait). */
  constructor(c: { db: Db; log: Logger }, io: LeadIO | null, o: { pause?: (ms: number) => Promise<void> } = {}) {
    this.c = c;
    this.io = io;
    this.pause = o.pause ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** One at a time: a send and the tick's delivery never type at once. */
  private exclusive<T>(f: () => Promise<T>): Promise<T> {
    const next = this.chain.then(f, f);
    this.chain = next.catch(() => {});
    return next;
  }

  /** The tab as it is now. `still`: its screen is what it was at the last look (nothing streaming, nobody typing). */
  private async look(): Promise<Look> {
    if (!this.io) return { pane: null, state: "unknown", draft: false, still: false, why: "this process can't see Radar's tabs" };
    try {
      const pane = await this.io.leadPane();
      if (!pane) return { pane: null, state: "no-tab", draft: false, still: false };
      const state: LeadState = pane.agentStatus === "working" ? "working" : pane.agentStatus === "blocked" ? "waiting" : "idle";
      const screen = await this.io.screen(pane.id);
      const still = screen === this.lastScreen;
      this.lastScreen = screen;
      return { pane, state, draft: hasDraft(screen, tuiOf(currentLeadHarness(this.c.db))), still };
    } catch (e) {
      return { pane: null, state: "unknown", draft: false, still: false, why: (e as Error).message };
    }
  }

  private says(l: Look, queued: number): string {
    // What the person sends next goes in after these, oldest first.
    const behind = queued ? ` (after the ${queued === 1 ? "one" : queued} already queued)` : "";
    switch (l.state) {
      case "idle":
        return l.draft
          ? `Radar's input box has a draft in it: your message waits until it's sent or cleared${behind}`
          : `Radar is idle: your message goes straight into its tab${behind}`;
      case "working":
        return `Radar is working: your message waits and goes in when its turn ends${behind}`;
      case "waiting":
        return "Radar's tab is waiting on an answer only you give there (a question or a permission prompt): your message waits until that's settled";
      case "no-tab":
        return "No Radar tab is open: your message waits until you start one (radar, or radar lead)";
      default:
        return `Radar's tabs can't be seen from here${l.why ? ` (${l.why})` : ""}: your message waits until they can`;
    }
  }

  /** Where Radar's tab stands, for the panel (looked at no more than once every 1.5 seconds). */
  async status(now = nowMs()): Promise<LeadStatus> {
    if (this.cached && now - this.cached.at < 1500) return this.cached.status;
    const l = await this.exclusive(() => this.look());
    const queued = leadMessages(this.c.db, { now }).filter((m) => m.state === "queued").length;
    const status: LeadStatus = {
      state: l.state,
      agent: l.pane?.agentStatus ?? null,
      pane: l.pane?.id ?? null,
      draft: l.draft,
      queued,
      says: this.says(l, queued),
    };
    this.cached = { at: now, status };
    return status;
  }

  /** The person's message, from the UI: typed into Radar's tab now if it's at rest and nothing's queued before it,
   *  otherwise queued. Throws LeadChatError for a message policy refuses (nothing is recorded). */
  async send(actor: string, raw: string, now = nowMs()): Promise<{ message: LeadMessage; said: string }> {
    const text = cleanTyped(raw);
    const why = typedProblem(actor, text);
    if (why) throw new LeadChatError(why);
    const id = `lm-${randomBytes(5).toString("hex")}`;
    event(this.c.db, actor, "lead_message", null, { id, text, via: "ui" });
    this.cached = null;
    await this.deliver(now, { settle: true });
    const message = leadMessages(this.c.db, { now }).find((m) => m.id === id) as LeadMessage;
    if (message.state === "typed") return { message, said: "Typed into Radar's tab" };
    const s = await this.status(now);
    return { message: { ...message, why: s.says }, said: `Queued. ${s.says}` };
  }

  /** Types the oldest queued message if Radar's tab is at rest: idle, its input box empty and still for two looks
   *  (`settle`: a second look a moment later, rather than waiting for the next tick), the turn seen to start
   *  (deliverToLead). Returns the id typed, if any. */
  deliver(now = nowMs(), o: { settle?: boolean } = {}): Promise<string | null> {
    return this.exclusive(async () => {
      const queued = leadMessages(this.c.db, { now }).filter((m) => m.state === "queued");
      const m = queued[0];
      if (!m || !this.io) return null;
      if (now - this.lastTyped < AFTER_TYPING_MS) return null;
      const d = await deliverToLead(this.io, m.text, {
        db: this.c.db,
        actor: m.by,
        via: "ui",
        ref: m.id,
        harness: currentLeadHarness(this.c.db),
        state: this.state,
        settle: o.settle ? 1 : 0,
        pause: this.pause,
      });
      if (d.outcome === "failed") this.c.log.warn("lead.type_failed", `couldn't type ${m.id} into Radar's tab: ${d.why}`);
      if (d.outcome !== "delivered") return null;
      event(this.c.db, m.by, "lead_message_typed", null, { id: m.id, pane: d.pane });
      this.lastTyped = now;
      this.lastScreen = null;
      this.cached = null;
      this.c.log.info("lead.typed", `typed the person's message ${m.id} into Radar's tab`);
      return m.id;
    });
  }

  /** Takes a queued message back, before it goes in. */
  drop(actor: string, id: string, now = nowMs()): LeadMessage {
    const m = leadMessages(this.c.db, { now }).find((x) => x.id === id);
    if (!m) throw new LeadChatError(`no message ${id}`);
    if (m.state !== "queued") throw new LeadChatError(m.state === "typed" ? "it's already in Radar's tab" : "it was already taken back");
    if (!actor.startsWith("human:")) throw new LeadChatError("only you can take a message back");
    event(this.c.db, actor, "lead_message_dropped", null, { id, why: "you took it back" });
    this.cached = null;
    return { ...m, state: "dropped", why: "you took it back" };
  }
}

// ------------------------------------------------------------------------------------------------- what's said
export type FoldItem =
  | { n: number; kind: "person"; at: number | null; text: string }
  | { n: number; kind: "radar"; at: number | null; text: string }
  /** The harness reporting a failed model call (a usage limit, a lost login), in its words. */
  | { n: number; kind: "failed"; at: number | null; text: string }
  /** A line Radar's own code or the harness put in the conversation ([conductor] news, a hook's note). */
  | { n: number; kind: "note"; at: number | null; text: string; from: string }
  | {
      n: number;
      kind: "tool";
      at: number | null;
      id: string;
      name: string;
      line: string;
      input: string;
      result: string | null;
      error: boolean;
    }
  | { n: number; kind: "compacted"; at: number | null };

type ToolItem = Extract<FoldItem, { kind: "tool" }>;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const str = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? v.map(str).join(" ") : "");

/** The tool family a call is, in Radar's terms (a shell in any harness's name is bash). */
const familyOf = (name: string): string | null => {
  const n = name.toLowerCase();
  return RADAR_TOOL[n] ?? (/^(shell|exec_command|local_shell|run_terminal_command|bash)$/.test(n) ? "bash" : null);
};

/** A tool call as one line: what it does, in a few words, with the paths under `cwd` made relative. */
function toolLine(name: string, input: Record<string, unknown>, cwd?: string): string {
  const rel = (p: string) => (cwd && p.startsWith(`${cwd}/`) ? p.slice(cwd.length + 1) : p);
  const path = rel(str(input.file_path ?? input.path ?? input.notebook_path ?? input.target_file));
  const fam = familyOf(name);
  let s: string;
  if (fam === "bash") s = `$ ${str(input.command ?? input.cmd).replace(/^(?:bash|sh|zsh) -l?c /, "")}`;
  else if (fam === "read") s = `Read ${path || "a file"}`;
  else if (fam === "edit") s = `Edit ${path || "a file"}`;
  else if (fam === "write") s = `Write ${path || "a file"}`;
  else if (fam === "grep") s = `Search for “${str(input.pattern)}”${path ? ` in ${path}` : ""}`;
  else if (fam === "find") s = `Find ${str(input.pattern ?? input.query)}${path ? ` in ${path}` : ""}`;
  else if (fam === "web") s = input.url ? `Fetch ${str(input.url)}` : `Search the web: ${str(input.query)}`;
  else {
    const arg = Object.values(input).find((v) => typeof v === "string" && v.trim()) as string | undefined;
    s = `${name}${arg ? ` ${rel(arg)}` : ""}`;
  }
  return clip(oneLine(s), 200);
}

/** A tool call's input as the panel shows it, expanded: a shell command as itself, anything else as JSON. */
function inputText(name: string, input: Record<string, unknown>): string {
  if (familyOf(name) === "bash") {
    const d = str(input.description).trim();
    return `${d ? `# ${d}\n` : ""}${str(input.command ?? input.cmd)}`;
  }
  return JSON.stringify(input, null, 2);
}

/** A person-side line that isn't the person: notes Radar's own code types or adds ([conductor], [news]…), and the
 *  harness's own (Claude Code's `<command-…>` and `<system-reminder>` blocks). */
const noteFrom = (text: string): string | null => {
  const t = text.trimStart();
  const tag = /^\[(conductor|news|ruling check|radar)\]/.exec(t);
  if (tag) return tag[1] as string;
  if (/^<[a-z-]+[ >]/.test(t)) return "harness";
  return null;
};

const MAX_TEXT = 20_000;
const MAX_TOOL = 2_000;

/** A session log folded for the panel, a few lines at a time: `add` the lines read since the last call. Keeps the last
 *  `keep` items; a tool result finds its call by id, however many reads apart they came. */
export class SessionFold {
  private items: FoldItem[] = [];
  private readonly open = new Map<string, ToolItem>();
  private n = 0;
  private readonly parts: (l: Record<string, unknown>) => SessionPart[];
  private readonly cwd: string | undefined;
  private readonly keep: number;
  constructor(parts: (l: Record<string, unknown>) => SessionPart[], o: { cwd?: string; keep?: number } = {}) {
    this.parts = parts;
    this.cwd = o.cwd;
    this.keep = o.keep ?? 400;
  }

  add(lines: Record<string, unknown>[]): void {
    for (const l of lines) {
      const at = whenOf(l.timestamp);
      for (const p of this.parts(l)) {
        if (p.kind === "result") {
          const t = this.open.get(p.id);
          if (!t) continue;
          t.result = clip(p.text, MAX_TOOL);
          t.error = p.error;
          this.open.delete(p.id);
          continue;
        }
        const n = ++this.n;
        if (p.kind === "compacted") this.items.push({ n, kind: "compacted", at });
        else if (p.kind === "call") {
          const t: ToolItem = {
            n,
            kind: "tool",
            at,
            id: p.id,
            name: p.name,
            line: toolLine(p.name, p.input, this.cwd),
            input: clip(inputText(p.name, p.input), MAX_TOOL),
            result: null,
            error: false,
          };
          this.items.push(t);
          this.open.set(p.id, t);
        } else if (p.failed) this.items.push({ n, kind: "failed", at, text: clip(p.text, MAX_TEXT) });
        else if (p.role === "assistant") this.items.push({ n, kind: "radar", at, text: clip(p.text, MAX_TEXT) });
        else {
          const from = noteFrom(p.text);
          this.items.push(
            from ? { n, kind: "note", at, text: clip(p.text, MAX_TEXT), from } : { n, kind: "person", at, text: clip(p.text, MAX_TEXT) },
          );
        }
      }
    }
    if (this.items.length > this.keep) {
      for (const gone of this.items.splice(0, this.items.length - this.keep)) if (gone.kind === "tool") this.open.delete(gone.id);
    }
  }

  list(): FoldItem[] {
    return this.items;
  }
}

// ------------------------------------------------------------------------------------------------- whose conversation
export type LeadSession = {
  harness: string | null;
  label: string | null;
  /** The configuration it runs on (harness/connection/model@effort), when Radar recorded one. */
  route: string | null;
  /** Changes whenever the lead starts another conversation or moves to another harness: the panel reads again. */
  key: string;
  id: string | null;
  file: string | null;
  /** The conversation can be read for the panel. */
  readable: boolean;
  /** Why not, in a sentence for the person. */
  why: string | null;
};

/** Which harness the lead runs on, and the conversation it's in: what `radar lead` recorded when it started one
 *  (`lead-started`), or where it's switching to (a `lead_switched` newer than that), else the lead's first
 *  configuration and its newest conversation in Radar's home. */
export function leadSession(c: { db: Db; home: Home; cfg: Config }): LeadSession {
  const note = <T>(job: string) => {
    const r = jobRuns.find(c.db, { job }, { order: [["at", "desc"]] });
    try {
      return r ? { at: r.at, ...(JSON.parse(r.note as string) as T) } : null;
    } catch {
      return null;
    }
  };
  let started = note<{ harness?: string; id?: string; since?: number; route?: string }>("lead-started");
  // A switch recorded after the session it left started: the panel follows it at once, before the new session's row.
  const sw = lastLeadSwitch(c.db);
  if (sw?.p.to && (!started || sw.at > started.at)) started = { at: sw.at, harness: sw.p.to.split("/")[0] as string, route: sw.p.to };
  let harness = started?.harness ?? null;
  if (!harness) {
    try {
      let tier: "frontier" | "small" = "frontier";
      try {
        tier = loadRole(c.home, "lead").tier;
      } catch {}
      harness = routesFor(c.cfg, "lead", tier, installed).routes[0]?.harness ?? null;
    } catch {
      harness = null;
    }
  }
  const route = started?.route ?? null;
  const key = (id: string | null) => `${harness ?? ""}:${id ?? ""}:${route ?? ""}`;
  if (!harness)
    return {
      harness: null,
      label: null,
      route: null,
      key: key(null),
      id: null,
      file: null,
      readable: false,
      why: "The lead has no configuration Radar can run (radar models).",
    };
  const label = harnessLabel(harness);
  const log = adapterOf(harness)?.sessionLog;
  if (!log?.parts)
    return {
      harness,
      label,
      route,
      key: key(started?.id ?? null),
      id: null,
      file: null,
      readable: false,
      why: `Radar runs on ${label}, whose adapter doesn't say how to read its conversations, so this shows only what you sent from here.`,
    };
  const id = started ? (started.id ?? null) : (note<{ id?: string }>("lead-session")?.id ?? newestSession(c, harness));
  const file = id ? log.file(c.home.root, { id, ...(started?.since ? { since: started.since } : {}) }) : null;
  if (!file || !existsSync(file))
    return {
      harness,
      label,
      route,
      key: key(id),
      id,
      file: null,
      readable: false,
      why: started
        ? `Radar is starting on ${label}: its conversation shows here once it begins.`
        : "No conversation with Radar yet: start one with radar (which opens Radar's tab) or radar lead.",
    };
  return { harness, label, route, key: key(id), id, file, readable: true, why: null };
}

export type LeadRead = { session: LeadSession; items: FoldItem[]; version: string };

/** Radar's conversation, read for the panel as it grows: each read folds only the new lines. A new conversation
 *  (another session, another harness) starts a new fold. */
export class LeadTranscript {
  private session: LeadSession | null = null;
  private checked = 0;
  private tail: Tail | null = null;
  private fold: SessionFold | null = null;
  /** The file and size `changed` last saw. */
  private seen: string | null = null;
  private readonly c: { db: Db; home: Home; cfg: Config };
  constructor(c: { db: Db; home: Home; cfg: Config }) {
    this.c = c;
  }

  private marker = "";
  private current(now: number): LeadSession {
    // Read again when the lead starts a session or switches (a cheap look), and every few seconds besides.
    const marker = leadMarker(this.c.db);
    if (!this.session || marker !== this.marker || now - this.checked > 5_000) {
      this.marker = marker;
      const s = leadSession(this.c);
      if (s.file !== this.session?.file || s.key !== this.session?.key) {
        this.tail = null;
        this.fold = null;
      }
      this.session = s;
      this.checked = now;
    }
    return this.session;
  }

  read(now = nowMs()): LeadRead {
    const s = this.current(now);
    const parts = s.harness ? adapterOf(s.harness)?.sessionLog?.parts : undefined;
    if (!s.readable || !s.file || !parts) return { session: s, items: [], version: "" };
    if (!this.tail || !this.fold) {
      const file = s.file;
      this.tail = new Tail(() => file);
      this.tail.tailOnly(4_000_000); // a long conversation: its last few MB is plenty for the panel
      this.fold = new SessionFold(parts, { cwd: this.c.home.root });
    }
    this.fold.add(this.tail.read());
    return { session: s, items: this.fold.list(), version: `${s.file}:${this.tail.offset}` };
  }

  /** Whether the conversation grew (or a new one began) since this was last asked (cheap: one stat), for the UI's live
   *  updates. */
  changed(now = nowMs()): boolean {
    const s = this.current(now);
    let size = -1;
    try {
      size = s.file ? statSync(s.file).size : -1;
    } catch {}
    const key = `${s.key}:${s.file}:${size}`;
    if (key === this.seen) return false;
    const first = this.seen === null;
    this.seen = key;
    return !first;
  }
}

/** Whether a message the UI typed shows in the conversation yet: a person's line, at or after it was typed, that says
 *  it (the prompt hook may add to it). */
export function seenIn(items: FoldItem[], m: LeadMessage): boolean {
  if (m.state !== "typed") return false;
  const want = oneLine(m.text);
  return items.some(
    (i) => i.kind === "person" && (i.at === null || i.at >= (m.typedAt ?? m.at) - 60_000) && oneLine(i.text).includes(want),
  );
}
