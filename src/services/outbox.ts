// The outbox: what a service would send that waits for the person's approval. A send whose grant is `ask` (anything
// other people read, and always anything that appears as the person) is held here instead of going out. The person
// sends it as it is, edits it and sends their version, sends it back with a note for Radar to rewrite, or drops it,
// from the inbox; Radar hears what came of it as news. Their edits are kept as edits to learn from.
//
// Sending runs in a process of its own (`radar outbox send <id>`), so the inbox and the web UI never wait on a
// service. It sends only what the person approved, exactly as they left it.
import { spawn } from "node:child_process";
import { type Db, event } from "../data/db.ts";
import type { OutboxRow } from "../data/tables/outbox.ts";
import * as outbox from "../data/tables/outbox.ts";
import { recordEdit } from "../learn/edits.ts";
import type { Home } from "../lib/home.ts";
import { newId } from "../lib/ids.ts";
import { BIN } from "../lib/self.ts";
import { nowMs } from "../lib/time.ts";
import { allServices } from "./index.ts";
import { type Action, type Outgoing, type Service, type ServiceCtx, ServiceError, serviceNews } from "./service.ts";

export type { OutboxRow };

type Who = { db: Db; home: Home; actor: string };

/** Holds what `act` would send for the person's approval; returns the row. */
export function hold(c: ServiceCtx, s: Service, act: Action, o: Outgoing): OutboxRow {
  const id = newId("ob", (x) => outbox.exists(c.db, { id: x }));
  outbox.insert(c.db, {
    id,
    service: s.id,
    action: act.verb,
    target: o.target,
    context: o.context ?? null,
    text: o.text,
    original: o.text,
    payload: JSON.stringify(o.payload),
    link: o.link ?? null,
    why: o.why ?? null,
    status: "waiting",
    asked_by: c.actor,
    ticket: process.env.RADAR_TICKET ?? null,
    created_at: nowMs(),
  });
  event(c.db, c.actor, "outbox_held", null, { id, service: s.id, action: act.verb, target: o.target });
  return outbox.get(c.db, id) as OutboxRow;
}

export const waitingOutbox = (db: Db): OutboxRow[] => outbox.list(db, { status: "waiting" }, { order: [["created_at", "asc"]] });
export const recentOutbox = (db: Db, limit = 20): OutboxRow[] => outbox.list(db, {}, { order: [["created_at", "desc"]], limit });
export const getOutbox = (db: Db, id: string): OutboxRow | null => outbox.get(db, id) ?? null;

function waitingRow(db: Db, id: string): OutboxRow {
  const r = outbox.get(db, id);
  if (!r) throw new ServiceError(`no ${id} in the outbox`);
  if (r.status !== "waiting") throw new ServiceError(`${id} is ${r.status}, not waiting`);
  return r;
}

const decide = (c: Who, id: string, p: outbox.OutboxPatch) => outbox.patch(c.db, id, { ...p, decided_by: c.actor, decided_at: nowMs() });

/** Starts sending an approved message in a process of its own. */
export function startSender(c: Who, id: string): void {
  spawn(process.execPath, [BIN, "outbox", "send", id], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, RADAR_HOME: c.home.root },
  }).unref();
}

/** The person's yes: sends it, as Radar wrote it or as they edited it (`text`). An edit is kept to learn from. */
export function approve(c: Who, id: string, text?: string, start: (c: Who, id: string) => void = startSender): string {
  const r = waitingRow(c.db, id);
  const final = text?.trim() ? text.trim() : r.text;
  decide(c, id, { status: "approved", text: final });
  if (final !== r.original)
    recordEdit(c.db, c.actor, { domain: "comms", context: `${r.service} ${r.action}: ${r.target}`, before: r.original, after: final });
  event(c.db, c.actor, "outbox_approved", r.ticket, { id, edited: final !== r.original });
  start(c, id);
  return `Sending ${r.target}${final !== r.original ? " (your version)" : ""}`;
}

/** Back to Radar with the person's note, to rewrite and ask again. */
export function sendBack(c: Who, id: string, note: string): string {
  const r = waitingRow(c.db, id);
  decide(c, id, { status: "returned", note });
  serviceNews(
    c.db,
    c.actor,
    r.service,
    `the person sent back ${id} (${r.target}) with a note: “${note}”. Rewrite it and send it again for their OK.`,
    r.ticket,
  );
  return `${id} is back with Radar, with your note`;
}

export function drop(c: Who, id: string): string {
  const r = waitingRow(c.db, id);
  decide(c, id, { status: "dropped" });
  serviceNews(c.db, c.actor, r.service, `the person dropped ${id} (${r.target}): it won't be sent.`, r.ticket);
  return `${id} dropped`;
}

function failedRow(db: Db, id: string): OutboxRow {
  const r = outbox.get(db, id);
  if (r?.status !== "failed") throw new ServiceError(`${id} isn't a message that failed to send`);
  return r;
}

/** Tries a message that failed to send again, as the person approved it. */
export function retryOutbox(c: Who, id: string, start: (c: Who, id: string) => void = startSender): string {
  const r = failedRow(c.db, id);
  decide(c, id, { status: "approved", result: null });
  start(c, id);
  return `Trying ${r.target} again`;
}

/** Gives up on a message that failed to send. */
export function dropFailed(c: Who, id: string): string {
  const r = failedRow(c.db, id);
  decide(c, id, { status: "dropped" });
  serviceNews(c.db, c.actor, r.service, `the person gave up on ${id} (${r.target}) after it failed to send.`, r.ticket);
  return `${id} dropped`;
}

/** Sends an approved message through its service, and records what came of it. Only an approved message is sent. */
export async function sendApproved(c: ServiceCtx, id: string, services: Service[] = allServices(c.cfg)): Promise<OutboxRow> {
  const r = outbox.get(c.db, id);
  if (!r) throw new ServiceError(`no ${id} in the outbox`);
  if (r.status !== "approved") throw new ServiceError(`${id} is ${r.status}: only what the person approved is sent`);
  const send = services.find((s) => s.id === r.service)?.actions?.find((a) => a.verb === r.action)?.send;
  try {
    if (!send) throw new ServiceError(`${r.service} ${r.action} can't send any more`);
    const o: Outgoing = {
      target: r.target,
      text: r.text,
      payload: JSON.parse(r.payload) as Record<string, unknown>,
      context: r.context,
      link: r.link,
    };
    const where = await send.deliver(c, o);
    outbox.patch(c.db, id, { status: "sent", result: where });
    event(c.db, c.actor, "service_call", r.ticket, { service: r.service, action: r.action, result: where.slice(0, 500), outbox: id });
    serviceNews(
      c.db,
      c.actor,
      r.service,
      `sent ${id} (${r.target})${r.text !== r.original ? ", as the person edited it" : ""}: ${where}`,
      r.ticket,
    );
  } catch (e) {
    const why = (e as Error).message.slice(0, 500);
    outbox.patch(c.db, id, { status: "failed", result: why });
    serviceNews(c.db, c.actor, r.service, `couldn't send ${id} (${r.target}), which the person approved: ${why}`, r.ticket);
  }
  return outbox.get(c.db, id) as OutboxRow;
}
