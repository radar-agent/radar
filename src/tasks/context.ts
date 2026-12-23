// Each ticket can carry a markdown context file (<home>/context/<id>.md) for anything longer than its brief: specs,
// research, logs worth keeping. The database holds the short, structured fields; the file holds the long prose, and
// the worker's prompt points to it by path, so an agent loads it only when it needs it.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Home } from "../lib/home.ts";
import type { Ticket } from "./tickets.ts";

export const contextPath = (h: Home, id: string) => join(h.context, `${id}.md`);

export function readContext(h: Home, id: string): string | null {
  const p = contextPath(h, id);
  return existsSync(p) ? readFileSync(p, "utf8") : null;
}

export function writeContext(h: Home, t: Ticket, body: string): string {
  const p = contextPath(h, t.id);
  writeFileSync(p, body.endsWith("\n") ? body : `${body}\n`);
  return p;
}

export function appendContext(h: Home, t: Ticket, heading: string, body: string): string {
  const p = contextPath(h, t.id);
  if (!existsSync(p)) writeFileSync(p, `# ${t.title}\n`);
  appendFileSync(p, `\n## ${heading}\n\n${body.trim()}\n`);
  return p;
}
