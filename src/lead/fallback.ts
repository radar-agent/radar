// The lead keeps going when its connection stops: if its harness reports a usage limit or a lost login in the middle
// of a conversation (read from the session log its adapter declares: Claude Code's, pi's and Codex's today), or as the
// session exits, or the connection reaches a spending cap set to hold, `radar lead` ends that session and opens a new
// one on the lead's next configuration, carrying over a summary of the conversation so far. The person sees a line
// saying what happened. Workers on the same connection are held too: the stop is recorded like a worker's (an
// agent_exit with the connection), so the conductor knows.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isAgentDown, isUsageLimit } from "../harness/down.ts";
import type { SessionMessage } from "../harness/harness.ts";
import { ADAPTERS, adapterOf } from "../harness/registry.ts";

/** Where a session's conversation is written, by its harness's adapter (sessionLog); null for a harness that declares
 *  none (the lead then can't notice a stop at all). `since`: when it started, for a harness that names its own
 *  session (Codex: the first log begun in `cwd` after it). */
export function sessionFile(harness: string, cwd: string, id: string, env: NodeJS.ProcessEnv = process.env, since?: number): string | null {
  return adapterOf(harness)?.sessionLog?.file(cwd, { id, env, ...(since !== undefined ? { since } : {}) }) ?? null;
}

/** The newest conversation a harness wrote in Radar's home, read from where its adapter says a conversation goes: the
 *  files in that folder named like one (`<id><suffix>`). Null for a harness whose files aren't named by their id. */
export function newestSession(c: { home: { root: string } }, harness: string): string | null {
  const probe = sessionFile(harness, c.home.root, "x");
  if (!probe || !basename(probe).startsWith("x")) return null;
  const dir = dirname(probe);
  const suffix = basename(probe).slice(1);
  if (!suffix || !existsSync(dir)) return null;
  const newest = readdirSync(dir)
    .filter((f) => f.endsWith(suffix) && f.length > suffix.length)
    .map((f) => ({ id: f.slice(0, -suffix.length), at: statSync(join(dir, f)).mtimeMs }))
    .filter((x) => sessionFile(harness, c.home.root, x.id) === join(dir, `${x.id}${suffix}`))
    .sort((x, y) => y.at - x.at)[0];
  return newest?.id ?? null;
}

type Line = Record<string, unknown>;

/** The message a session line carries, read by its harness's adapter; without one named, by the first adapter that
 *  reads it as one. */
export function messageOf(l: Line, harness?: string): SessionMessage | null {
  if (harness) return adapterOf(harness)?.sessionLog?.message(l) ?? null;
  for (const a of ADAPTERS) {
    const m = a.sessionLog?.message(l);
    if (m) return m;
  }
  return null;
}

/** Why the session stopped working (the harness's words), when a failed model call says the agent is down. */
export function downIn(lines: Line[], harness?: string): string | null {
  for (const l of lines) {
    const m = messageOf(l, harness);
    if (m?.failed && isAgentDown(m.text)) return m.text.trim().slice(0, 300);
  }
  return null;
}

/** A session's log as it grows (Tail): its file found once, and looked for until it's there (a harness that names its
 *  own session writes it only once it starts). */
export function watchSession(harness: string, cwd: string, id: string, since: number, env: NodeJS.ProcessEnv = process.env): Tail {
  let found: string | null = null;
  return new Tail(() => (found ??= sessionFile(harness, cwd, id, env, since)));
}

/** A carry-over for the next session: the conversation's last turns, oldest first, within a budget. */
export function summarize(lines: Line[], maxChars = 6000, harness?: string): string {
  const turns: string[] = [];
  for (const l of lines) {
    const m = messageOf(l, harness);
    if (!m || m.failed || !m.text.trim()) continue;
    // Tool results come back as user messages with no text of their own; hook and system notes start with tags.
    if (m.role === "user" && /^<|^\[(?:conductor|news|ruling check|radar)\]/.test(m.text.trim())) continue;
    turns.push(`${m.role === "user" ? "The person" : "You"}: ${m.text.trim().replace(/\n{3,}/g, "\n\n")}`);
  }
  const out: string[] = [];
  let used = 0;
  for (const t of turns.reverse()) {
    const clipped = t.length > 1500 ? `${t.slice(0, 1500)}…` : t;
    if (used + clipped.length > maxChars) break;
    out.unshift(clipped);
    used += clipped.length;
  }
  return out.join("\n\n");
}

/** Reads the lines appended to a growing JSONL file since the last call. */
export class Tail {
  private pos = 0;
  private rest = "";
  private midLine = false;
  private readonly file: () => string | null;
  constructor(file: () => string | null) {
    this.file = file;
  }
  /** Where the next read starts, in bytes. */
  get offset(): number {
    return this.pos;
  }
  /** Reads only a long file's last `bytes` from here on (the line cut in two there is skipped). */
  tailOnly(bytes: number): void {
    const f = this.file();
    if (!f || !existsSync(f)) return;
    const size = statSync(f).size;
    if (size - this.pos > bytes) {
      this.pos = size - bytes;
      this.rest = "";
      this.midLine = true;
    }
  }
  read(): Line[] {
    const f = this.file();
    if (!f || !existsSync(f)) return [];
    const size = statSync(f).size;
    if (size < this.pos) {
      this.pos = 0;
      this.midLine = false;
    }
    if (size === this.pos) return [];
    const fd = openSync(f, "r");
    const buf = Buffer.alloc(size - this.pos);
    readSync(fd, buf, 0, buf.length, this.pos);
    closeSync(fd);
    this.pos = size;
    const text = this.rest + buf.toString("utf8");
    const parts = text.split("\n");
    this.rest = parts.pop() ?? "";
    if (this.midLine) {
      parts.shift();
      this.midLine = false;
    }
    return parts.flatMap((p) => {
      try {
        return [JSON.parse(p) as Line];
      } catch {
        return [];
      }
    });
  }
  /** Everything in the file. */
  all(): Line[] {
    const f = this.file();
    if (!f || !existsSync(f)) return [];
    return readFileSync(f, "utf8")
      .split("\n")
      .flatMap((p) => {
        try {
          return p.trim() ? [JSON.parse(p) as Line] : [];
        } catch {
          return [];
        }
      });
  }
}

export { isUsageLimit };
