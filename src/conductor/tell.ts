// Talking to a worker while it runs, and seeing what it's doing.
//
// `radar tell <ticket> "…"` (the lead or the person) leaves a message for the ticket's running worker. It arrives
// between steps: Claude Code gets it after its next tool call (a PostToolUse hook adds it to the context), pi as a
// steering message after its current tool calls (its Radar extension). A message that a run ends before receiving
// goes into the next run's context instead, so nothing said is lost.
//
// `radar peek <ticket>` shows what the worker is doing: how long it's run and on what, its last steps (the tool calls
// the hook saw), the tail of what it printed, and messages still on their way. A worker on another machine shows
// the same, streamed through the hub.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Actor, type Db, event } from "../data/db.ts";
import * as workerMessages from "../data/tables/worker-messages.ts";
import * as workers from "../data/tables/workers.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { recentSteps } from "../policy/stuck.ts";
import { getTicket } from "../tasks/tickets.ts";

export class TellError extends Error {
  override name = "TellError";
}

export type WorkerMessage = {
  id: number;
  ticket: string;
  epoch: number;
  text: string;
  from: string;
  at: number;
  delivered_at: number | null;
};

const who = (actor: string) => (/via lead|^agent:lead/.test(actor) ? "the lead" : actor.startsWith("human:") ? "the person" : actor);

/** Leaves a message for the ticket's running worker. */
export function tell(db: Db, actor: Actor, ticket: string, text: string): WorkerMessage {
  const t = getTicket(db, ticket);
  if (!t) throw new TellError(`no ticket ${ticket}`);
  if (!text.trim()) throw new TellError('say something: radar tell <ticket> "…"');
  if (t.status !== "in_progress" || !t.claimed_by)
    throw new TellError(
      `${ticket} isn't running (it's ${t.claimed_by === null && t.status === "in_progress" ? "between workers" : t.status}): put it in the brief or a note for its next run instead`,
    );
  const id = workerMessages.add(db, ticket, t.claim_epoch, text.trim(), actor, nowMs());
  event(db, actor, "worker_told", ticket, { id, epoch: t.claim_epoch, text: text.trim().slice(0, 500) });
  return pending(db, ticket).find((m) => m.id === id) as WorkerMessage;
}

/** Messages not yet delivered to the ticket's worker, oldest first. */
export function pending(db: Db, ticket: string): WorkerMessage[] {
  return workerMessages.undelivered(db, ticket);
}

/** Takes the ticket's undelivered messages, marks them delivered, and returns them as text for the agent (or null). */
export function deliver(db: Db, ticket: string, epoch: number | null, how: "mid-run" | "at start"): string | null {
  const ms = pending(db, ticket);
  if (!ms.length) return null;
  const now = nowMs();
  for (const m of ms) workerMessages.patch(db, m.id, { delivered_at: now });
  event(db, "radar", "worker_message_delivered", ticket, { ids: ms.map((m) => m.id), epoch, how });
  const body = ms.map((m) => `- From ${who(m.from)}: ${m.text}`).join("\n");
  return how === "mid-run"
    ? `[radar] A message for you while you work:\n${body}\nTake it into account from here. If it changes your plan, say so in a sentence and go on; don't start over unless it asks you to.`
    : `Messages left for this ticket that its last run didn't get to read:\n${body}`;
}

/** Where a worker's run writes what it prints (ANSI stripped), for `radar peek` and the UI. */
export const outputFile = (home: Home, ticket: string, epoch: number) => join(home.logs, "workers", `${ticket}-${epoch}.log`);
export function appendOutput(home: Home, ticket: string, epoch: number, text: string): void {
  const f = outputFile(home, ticket, epoch);
  if (!existsSync(join(home.logs, "workers"))) mkdirSync(join(home.logs, "workers"), { recursive: true });
  appendFileSync(f, `${text.replace(/\x1b\[[0-9;]*m|\x1b\][^\x07]*\x07/g, "")}\n`);
}

export type Peek = {
  ticket: string;
  title: string;
  status: string;
  epoch: number;
  running: boolean;
  startedAt: number | null;
  route: string | null;
  /** Where it runs: local, or a worker machine's name. */
  machine: string | null;
  steps: string[];
  output: string[];
  pending: WorkerMessage[];
  told: WorkerMessage[];
};

/** What a ticket's worker is doing now, or did last. */
export function peek(c: { db: Db; home: Home }, ticket: string, lines = 40): Peek {
  const t = getTicket(c.db, ticket);
  if (!t) throw new TellError(`no ticket ${ticket}`);
  const w = workers.find(c.db, { ticket }, { order: [["epoch", "desc"]] });
  const epoch = w?.epoch ?? t.claim_epoch;
  const f = outputFile(c.home, ticket, epoch);
  const output = existsSync(f)
    ? readFileSync(f, "utf8")
        .split("\n")
        .filter((l) => l.trim())
        .slice(-lines)
    : [];
  const told = workerMessages.recent(c.db, ticket);
  return {
    ticket,
    title: t.title,
    status: t.status,
    epoch,
    running: t.status === "in_progress" && Boolean(t.claimed_by),
    startedAt: w?.started_at ?? null,
    route: w?.route ?? null,
    machine: w?.machine ?? null,
    steps: recentSteps(c.db, ticket, epoch, 15),
    output,
    pending: pending(c.db, ticket),
    told: told.reverse(),
  };
}
