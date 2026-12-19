// `radar hook <event> --harness <name>`: the entry point every harness calls, with the payload on stdin. It normalizes
// the payload and answers in the harness's format through its adapter (src/harness/registry.ts). Every decision is
// logged; every denial is also an event.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { deliver } from "../conductor/tell.ts";
import type { Db } from "../data/db.ts";
import { event } from "../data/db.ts";
import * as workers from "../data/tables/workers.ts";
import { mcpFor } from "../harness/mcp.ts";
import { adapter } from "../harness/registry.ts";
import { leadAlive, leadAsked, leadDone } from "../lead/pulse.ts";
import { beatListener, leadBriefing, leadNews } from "../lead/wake.ts";
import { loadConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";
import { type Decision, decide, normalizeAll } from "../policy/policy.ts";
import { noteCall, noteResult } from "../policy/stuck.ts";
import { loadRole, type Role } from "../roles/roles.ts";
import { classify, stanceHint } from "../stance/classify.ts";
import { TOOL_GUARDS } from "./guards.ts";

/** `messages`: on a worker machine, this run's waiting messages, already fetched from the hub; absent on the hub, where
 *  they're read from the database. */
export type HookCtx = { home: Home; db: Db; log: Logger; env: NodeJS.ProcessEnv; messages?: string | null };

const takeMessage = (c: HookCtx, ticket: string, epoch: number) =>
  c.messages !== undefined ? c.messages : deliver(c.db, ticket, epoch, "mid-run");

/** The role whose policy the calling agent gets: RADAR_ROLE, else `lead` (a session the person started themselves). */
function roleOf(c: HookCtx): Role {
  return loadRole(c.home, c.env.RADAR_ROLE || "lead", c.env.RADAR_ROLE_VARIANT || null);
}
/** The calling agent's role as recorded in events and logs; its policy still comes from roleOf. */
const recordedRole = (c: HookCtx): string => c.env.RADAR_ROLE || "unattributed";

/** For a harness that can't add to a prompt (adapter `prompt` is null): what the prompt hook would have added, held in
 *  a file per session until the agent's next tool call or the end of its turn. */
const heldFile = (c: HookCtx, payload: Record<string, unknown>): string | null => {
  const session = String(payload.session_id ?? payload.sessionId ?? "").replace(/[^A-Za-z0-9_-]/g, "");
  return session ? join(c.home.root, "run", "held", `${session}.md`) : null;
};
function hold(c: HookCtx, payload: Record<string, unknown>, text: string): void {
  const f = heldFile(c, payload);
  if (!f || !text) return;
  mkdirSync(dirname(f), { recursive: true });
  appendFileSync(f, `${text}\n\n`);
}
function takeHeld(c: HookCtx, payload: Record<string, unknown>): string {
  const f = heldFile(c, payload);
  if (!f || !existsSync(f)) return "";
  const text = readFileSync(f, "utf8").trim();
  rmSync(f, { force: true });
  return text;
}

/** The lead: a session with no role, or the lead's own (never a worker on a ticket). */
const isLead = (c: HookCtx) => (c.env.RADAR_ROLE || "lead") === "lead" && !c.env.RADAR_TICKET;
/** Radar's own session, started by `radar lead`. A session the person started is governed as the lead but has no pulse. */
const isRadar = (c: HookCtx) => c.env.RADAR_ROLE === "lead" && !c.env.RADAR_TICKET;

/** Returns what to print on stdout. */
export function handleHook(c: HookCtx, ev: string, harness: string, stdin: string): string {
  const io = adapter(harness).hook;
  let payload: Record<string, unknown> = {};
  try {
    payload = stdin.trim() ? JSON.parse(stdin) : {};
  } catch {
    throw new Error(`hook ${ev}: stdin isn't JSON`);
  }
  if (ev === "post-tool") {
    const ticket = c.env.RADAR_TICKET;
    const epoch = Number(c.env.RADAR_EPOCH);
    // The call is no longer in flight; the silence watchdog's clock runs again.
    if (ticket && Number.isInteger(epoch) && epoch > 0) noteResult(c.db, ticket, epoch, normalizeAll(harness, payload));
    // Harnesses that steer on post-tool get a waiting message here (src/conductor/tell.ts).
    if (io.steerOn !== "post-tool") return io.postTool(null, payload);
    const msg = ticket && Number.isInteger(epoch) && epoch > 0 ? takeMessage(c, ticket, epoch) : null;
    const held = io.prompt ? "" : takeHeld(c, payload);
    return io.postTool([held, msg].filter(Boolean).join("\n\n") || null, payload);
  }
  if (ev === "pre-tool") {
    if (isRadar(c)) leadAlive(c.db, nowMs()); // a tool call: its model is working (src/lead/pulse.ts)
    const calls = normalizeAll(harness, payload);
    const role = roleOf(c);
    const cfg = loadConfig(c.home);
    const attribution = cfg.attribution;
    // A call that touches several files is allowed only if each is; the first denial is the answer.
    let call = calls[0] as (typeof calls)[number];
    let d: Decision = { allow: true };
    // The servers this role is given, read only when a call is an MCP tool's.
    const mcp = calls.some((x) => x.name.startsWith("mcp__")) ? Object.keys(mcpFor({ db: c.db, cfg, home: c.home }, role.name)) : [];
    const run =
      c.env.RADAR_TICKET && Number(c.env.RADAR_EPOCH) > 0
        ? workers.get(c.db, { ticket: c.env.RADAR_TICKET, epoch: Number(c.env.RADAR_EPOCH) })
        : undefined;
    const stage = run?.stage ?? null;
    for (const x of calls) {
      call = x;
      d = decide(x, role, c.home, { attribution, mcp, stage });
      if (!d.allow) break;
    }
    // What modules check on top of the policy (src/hook/guards.ts).
    const gc = { db: c.db, cfg, role, actor: `agent:${recordedRole(c)}`, ticket: c.env.RADAR_TICKET ?? null };
    for (const g of TOOL_GUARDS.list()) {
      if (!d.allow) break;
      const reason = g.check?.(call, gc);
      if (reason) d = { allow: false, reason };
    }
    const ticket = c.env.RADAR_TICKET ?? null;
    const what =
      call.tool === "bash" ? String(call.input.command ?? "").slice(0, 200) : String(call.input.file_path ?? call.input.path ?? "");
    // A worker's run is watched for repetition; a loop is denied.
    const epoch = Number(c.env.RADAR_EPOCH);
    const stuck = ticket && Number.isInteger(epoch) && epoch > 0 ? noteCall(c.db, ticket, epoch, call, !d.allow) : null;
    if (stuck) {
      c.log.warn("worker.stuck", `${stuck.kind}: ${stuck.what} (${stuck.action})`, {
        role: recordedRole(c),
        task: ticket ?? undefined,
        harness,
      });
      return io.deny(stuck.message);
    }
    // Harnesses that steer on pre-tool get a waiting message on an allowed call's reply.
    const steer =
      d.allow && io.steerOn === "pre-tool" && ticket && Number.isInteger(epoch) && epoch > 0 ? takeMessage(c, ticket, epoch) : null;
    if (d.allow) {
      for (const g of TOOL_GUARDS.list()) g.allowed?.(call, gc);
      c.log.debug("policy.allow", `${call.name} ${what}`, { role: recordedRole(c), task: ticket ?? undefined, harness });
      return io.allow(steer);
    }
    c.log.warn("policy.deny", `${call.name} ${what}: ${d.reason}`, { role: recordedRole(c), task: ticket ?? undefined, harness });
    event(c.db, `agent:${recordedRole(c)}`, "tool_denied", ticket, { tool: call.name, what, reason: d.reason, harness });
    return io.deny(d.reason);
  }
  if (ev === "prompt") {
    if (isRadar(c)) leadAsked(c.db, nowMs()); // a message reached it: an answer should follow (src/lead/pulse.ts)
    const text = String(payload.prompt ?? "");
    // Only a person typing is read for rulings: an attended session or a worker's interactive tab. Every other prompt
    // is Radar's own text (a brief, a reviewer's diff).
    const role = c.env.RADAR_ROLE || "lead";
    const typed = c.env.RADAR_EPOCH ? loadConfig(c.home).workerMode === "interactive" : ["lead", "interviewer"].includes(role);
    const cls = classify(typed ? text : "");
    const hint = stanceHint(cls);
    c.log.debug("stance.classify", `${cls.kind}: ${text.slice(0, 80)}`, { harness });
    if (cls.kind === "ruling" && hint) event(c.db, "hook", "ruling_candidate", c.env.RADAR_TICKET ?? null, { text: text.slice(0, 500) });
    // A harness that can't add to a prompt: the hint waits for the next tool call or the turn's end; the stop hook
    // delivers the lead's news.
    if (!io.prompt) {
      hold(c, payload, hint);
      return "";
    }
    // The lead's waiting news rides on the person's message.
    const news = isLead(c) ? leadBriefing(c.db) : "";
    const add = [hint, news].filter(Boolean).join("\n\n");
    return io.prompt(add);
  }
  if (ev === "stop") {
    // The agent is about to sit idle: the lead gets its news so it never idles with news unread. `payload.idle` is a
    // beat from a harness that polls while idle; it tells the conductor the lead's news is delivered without typing
    // into the tab. Only a turn's own end counts: some harnesses also fire Stop at shutdown (reason "shutdown").
    if (payload.reason !== undefined && payload.reason !== "end_turn") return io.stop("");
    if (isRadar(c)) {
      // A turn ended: its model answered, and the session is at rest until the next message (src/lead/pulse.ts).
      const at = nowMs();
      if (!payload.idle) leadAlive(c.db, at);
      leadDone(c.db, at);
    }
    const held = io.prompt ? "" : takeHeld(c, payload);
    if (!isLead(c)) return io.stop(held);
    if (payload.idle) beatListener(c.db, nowMs());
    return io.stop([held, leadNews(c.db, "turn-end", loadConfig(c.home).askLeadMs)].filter(Boolean).join("\n\n"));
  }
  throw new Error(`unknown hook event ${ev} (pre-tool, post-tool, prompt, stop)`);
}
