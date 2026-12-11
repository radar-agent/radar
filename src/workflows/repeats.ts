// Runs of a stage that keep running the same few commands and change nothing by hand: jobs a script role could do with
// no model (src/conductor/script.ts). `radar workflow repeats` lists them, with the script each would be; the lead
// writes the role from it, puts it first in a workflow rule, and checks `radar workflow numbers` that it holds up.
import type { Db } from "../data/db.ts";
import { runCalls } from "./data/numbers.ts";

export type Repeat = {
  stage: string;
  /** The roles that ran them. */
  roles: string[];
  runs: number;
  tickets: number;
  /** Fresh tokens a run, on average. */
  fresh: number;
  /** The commands, in order, quoted text and hashes stood in for: a draft to check, not a script to run as it is. */
  commands: string[];
  /** A command was cut at the length a run's calls are recorded to (120 characters). */
  cut: boolean;
};

/** A shell command that only reads, which a script doesn't need. */
const READS =
  /^(git (status|log|diff|show|branch|fetch|rev-parse|remote)|ls|cat|head|tail|grep|rg|find|pwd|echo|wc|which|radar (pr show|show|get|list|peek|context|events|search|help|workflow))\b/;
/** A tool's call, recorded as its name and target rather than a shell command. */
const TOOL = /^(mcp__\S+|[A-Z][A-Za-z]*)(\s|$)/;
/** A tool's call that changes a file by hand: judgment no script has. */
const EDITS = /^(Edit|Write|MultiEdit|NotebookEdit|ApplyPatch|Patch)(\s|$)/;
/** The length a call's text is cut to where it's recorded (src/policy/stuck.ts). */
const RECORDED = 120;

/** A command as two runs doing the same job share it: quoted text, hashes and runs of spaces don't make them differ. */
export const sameJob = (cmd: string): string =>
  cmd
    .replace(/"[^"]*"|'[^']*'/g, '"…"')
    .replace(/\b[0-9a-f]{7,40}\b/g, "<sha>")
    .replace(/\s+/g, " ")
    .trim();

/** Stages' runs since `since` that ran only shell commands, the same ones in the same order (reads and `radar done`
 *  aside), on at least two tickets and at least `min` times, most tokens spent first. */
export function repeats(db: Db, since: number, o: { stage?: string; min?: number; most?: number } = {}): Repeat[] {
  const min = o.min ?? 3;
  const most = o.most ?? 8;
  type Run = { stage: string; role: string; ticket: string; fresh: number; cmds: string[]; edits: boolean; cut: boolean };
  const runs = new Map<string, Run>();
  for (const c of runCalls(db, since)) {
    if (o.stage && c.stage !== o.stage) continue;
    const key = `${c.ticket}#${c.epoch}`;
    let r = runs.get(key);
    if (!r) {
      r = { stage: c.stage, role: c.role, ticket: c.ticket, fresh: c.fresh, cmds: [], edits: false, cut: false };
      runs.set(key, r);
    }
    if (c.kind === "refused") continue;
    const what = c.what.trim();
    if (TOOL.test(what)) {
      if (EDITS.test(what)) r.edits = true;
      continue;
    }
    if (READS.test(what) || /^radar\s+done\b/.test(what)) continue;
    const cmd = sameJob(what);
    if (r.cmds.at(-1) === cmd) continue;
    r.cmds.push(cmd);
    if (what.length >= RECORDED) r.cut = true;
  }
  const groups = new Map<string, Run[]>();
  for (const r of runs.values()) {
    if (r.edits || !r.cmds.length || r.cmds.length > most) continue;
    const key = `${r.stage}\n${r.cmds.join("\n")}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()]
    .filter((g) => g.length >= min && new Set(g.map((r) => r.ticket)).size >= 2)
    .map((g) => {
      const first = g[0] as Run;
      return {
        stage: first.stage,
        roles: [...new Set(g.map((r) => r.role))].sort(),
        runs: g.length,
        tickets: new Set(g.map((r) => r.ticket)).size,
        fresh: Math.round(g.reduce((n, r) => n + r.fresh, 0) / g.length),
        commands: first.cmds,
        cut: g.some((r) => r.cut),
      };
    })
    .sort((a, b) => b.runs * b.fresh - a.runs * a.fresh);
}
