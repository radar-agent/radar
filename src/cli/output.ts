// What commands print: a line of output, a record, a table of records, a list of tickets.

import { local, nowMs } from "../lib/time.ts";
import type { Record_, Resource } from "../resources/registry.ts";
import { awaitStop, STOP_WAIT_MS } from "../tasks/finish.ts";
import { blockersOf, type Ticket } from "../tasks/tickets.ts";
import type { Ctx } from "./context.ts";

/** Prints a line; returns 0, so a command can end with `return out(…)`. */
export function out(s: string): number {
  process.stdout.write(`${s}\n`);
  return 0;
}

export const showValue = (f: { type: string } | undefined, v: unknown): string => {
  if (v === null || v === undefined) return "-";
  if (f?.type === "timestamp" && typeof v === "number") return local(v);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};

export function printRecord(r: Resource, rec: Record_): void {
  const w = Math.max(...Object.keys(rec).map((k) => k.length));
  for (const [k, v] of Object.entries(rec)) {
    const text = showValue(r.fields[k], v);
    process.stdout.write(`${k.padEnd(w)}  ${text.includes("\n") ? `\n${text.replace(/^/gm, "    ")}` : text}\n`);
  }
}

export function printTable(r: Resource, rows: Record_[]): void {
  if (!rows.length) return void out("(none)");
  const cols = r.columns;
  const cells = rows.map((row) => cols.map((k) => showValue(r.fields[k], row[k]).replace(/\n/g, " ")));
  const widths = cols.map((k, i) => Math.min(60, Math.max(k.length, ...cells.map((c) => (c[i] as string).length))));
  const line = (vals: string[]) =>
    vals.map((v, i) => (i === cols.length - 1 ? v : v.slice(0, widths[i]).padEnd(widths[i] as number))).join("  ");
  process.stdout.write(`${line(cols)}\n${cells.map(line).join("\n")}\n`);
}

export function printTickets(c: Ctx, ts: Ticket[]): number {
  if (!ts.length) return out("(none)");
  for (const t of ts) {
    const blockers = t.status === "todo" || t.status === "backlog" ? blockersOf(c.db, t.id) : [];
    const tags = [
      t.repo ? `[${t.repo}]` : "",
      blockers.length ? `blocked by ${blockers.map((b) => b.id).join(",")}` : "",
      t.attempts ? `attempts ${t.attempts}` : "",
      t.defer_until && t.defer_until > nowMs() ? `retry ${local(t.defer_until, "time")}` : "",
    ].filter(Boolean);
    process.stdout.write(`${t.id}  P${t.priority}  ${t.status.padEnd(11)}  ${t.title}${tags.length ? `  (${tags.join("; ")})` : ""}\n`);
  }
  return 0;
}

/** After a running ticket's worker was asked to stop: waits for it to hand the ticket on, and says how it went. */
export function stopMessage(c: Ctx, id: string): string {
  process.stderr.write(`asked ${id}'s worker to stop; waiting for it to save its work and hand the ticket on…\n`);
  const r = awaitStop(c, id);
  const how = r.answered
    ? "its worker stopped and handed it on"
    : `its worker didn't answer within ${STOP_WAIT_MS / 1000}s, so it was handed on from here`;
  return `${id} is ${r.ticket.status}: ${how}${r.wip ? `; its uncommitted work is saved as ${r.wip} on ${r.ticket.branch}` : ""}`;
}
