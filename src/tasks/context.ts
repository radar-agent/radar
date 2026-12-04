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

/** The prompt a worker's agent starts with: small, with pointers to load the rest on demand. */
export function workerPrompt(h: Home, t: Ticket, o: { cwd: string; inSlot: boolean }): string {
  const ctx = existsSync(contextPath(h, t.id)) ? contextPath(h, t.id) : null;
  const lines = [
    `You are a Radar worker on ticket ${t.id}: ${t.title}`,
    "",
    t.brief ? `## Brief\n${t.brief}` : "",
    t.acceptance.length ? `## Acceptance\n${t.acceptance.map((a) => `- [${a.done ? "x" : " "}] ${a.text}`).join("\n")}` : "",
    t.handoff ? `## Handoff from the last attempt\n${t.handoff}` : "",
    ctx ? `## Context\nLonger context is in ${ctx}; read it when you need it.` : "",
    "## How to work",
    o.inSlot
      ? `- You're in a reusable checkout at ${o.cwd}, on branch ${t.branch}. Commit your work to this branch. Don't create other worktrees or clones, and don't delete node_modules or build caches: they're shared with the next ticket.`
      : `- Work from ${o.cwd}.`,
    `- Record progress: radar note ${t.id} "<what you learned or decided>"`,
    `- Found other work? File it, don't widen this ticket: radar new "<title>" --discovered-from ${t.id}`,
    `- When finished: radar done ${t.id} --handoff "<what you did, what's left, anything surprising>"`,
    `- Stuck and need a human? radar done ${t.id} --review --handoff "<the question>"`,
  ];
  return lines.filter(Boolean).join("\n");
}
