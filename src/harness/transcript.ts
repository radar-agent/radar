// How a headless worker's tab reads to a person watching it. The agent's own event stream is a wall of tool calls;
// this turns it into three layers, so the pane answers "what is it doing and why" at a glance:
//   - what it says (its reasoning between steps), in full, wrapped, as the loudest thing on screen;
//   - each step as its purpose ("Fetch master and rebase onto it"), with the command itself dimmed underneath;
//   - how the step went: a ✓ or ✗ and the line of output that matters, dimmed.
// Both harnesses (Claude Code, pi) feed it the same calls, so the tab looks the same whichever runs the worker.
import { local, nowMs } from "../lib/time.ts";

const ESC = "\x1b[";
const c = {
  dim: (s: string) => `${ESC}2m${s}${ESC}0m`,
  bold: (s: string) => `${ESC}1m${s}${ESC}0m`,
  cyan: (s: string) => `${ESC}36m${s}${ESC}0m`,
  green: (s: string) => `${ESC}32m${s}${ESC}0m`,
  red: (s: string) => `${ESC}31m${s}${ESC}0m`,
  yellow: (s: string) => `${ESC}33m${s}${ESC}0m`,
};

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s);

/** Word-wraps text to the width, keeping the author's own line breaks and indenting continuation lines. */
export function wrap(text: string, width: number, indent = ""): string[] {
  const out: string[] = [];
  const w = Math.max(20, width - indent.length);
  for (const para of text.replace(/\r/g, "").split("\n")) {
    let first = true;
    if (!para.trim()) {
      if (out.length && out.at(-1) !== indent) out.push(indent);
      continue;
    }
    // A list item's continuation lines hang under its text, not under its bullet.
    const lead = /^(\s*(?:[-*•]|\d+[.)])\s+)/.exec(para)?.[1] ?? /^\s*/.exec(para)?.[0] ?? "";
    const hang = " ".repeat(lead.length);
    let line = "";
    for (const word of para.slice(lead.length).trim().split(/\s+/)) {
      const room = w - (out.length && line === "" ? hang.length : lead.length);
      if (line && visible(line).length + 1 + visible(word).length > room) {
        out.push(indent + (first ? lead : hang) + line);
        first = false;
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    if (line) out.push(indent + (first ? lead : hang) + line);
  }
  while (out.length && out.at(-1) === indent) out.pop();
  return out;
}

const visible = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

/** The little markdown agents write (**bold**, `code`), as terminal styling instead of punctuation. */
export const inline = (s: string) =>
  s
    .replace(/\*\*([^*\n]+)\*\*/g, (_, t: string) => c.bold(t))
    .replace(/`([^`\n]+)`/g, (_, t: string) => c.cyan(t))
    .replace(/^#{1,6}\s+(.*)$/gm, (_, t: string) => c.bold(t));

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const lines = (s: string) =>
  s
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim());

/** Tool results arrive as a string or as content blocks; this flattens them to text. */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (typeof b === "string" ? b : str((b as { text?: unknown }).text))).join("\n");
  if (content && typeof content === "object" && "content" in content) return resultText((content as { content: unknown }).content);
  return str(content);
}

type Todo = { content?: string; status?: string; activeForm?: string };

/** An output line that says something went wrong, even when the command itself exited cleanly (a pipe to tail). */
const PROBLEM =
  /^\s*(error\b|fatal\b|npm ERR!|ERR_|FAIL\b|✗|×|x\s)|CONFLICT \(|command not found|No such file|No package found|Permission denied|\b[1-9]\d* (errors?|failed|failing)\b/i;

export class Transcript {
  private readonly cwd: string | undefined;
  private readonly width: () => number;
  private readonly names = new Map<string, string>();
  private steps = 0;
  private readonly t0 = nowMs();
  private readonly label: string;

  constructor(o: { cwd?: string; label?: string; width?: () => number } = {}) {
    this.cwd = o.cwd;
    this.label = o.label ?? "worker";
    this.width = o.width ?? (() => Math.min(process.stdout.columns || 120, 140));
  }

  private rel(p: string) {
    return this.cwd
      ? p
          .split(`${this.cwd}/`)
          .join("")
          .replace(new RegExp(`^${this.cwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`), ".")
      : p;
  }

  /** The terminal title (Herdr shows it on the pane): who this is and how far along, without scrolling. */
  private title(): string {
    const mins = Math.round((nowMs() - this.t0) / 60_000);
    return `\x1b]0;${this.label} · step ${this.steps} · ${mins}m\x07`;
  }

  /** Something the agent said between steps: its reasoning, shown in full. */
  say(text: string): string | null {
    const t = text.trim();
    if (!t) return null;
    return ["", ...wrap(inline(t), this.width(), "  ").map((l, i) => (i === 0 ? `${c.bold("●")} ${l.slice(2)}` : l))].join("\n");
  }

  /** One step: its purpose first, then the exact call, dimmed. `id` pairs it with its result later. */
  tool(name: string, input: Record<string, unknown>, id?: string): string {
    this.steps++;
    if (id) this.names.set(id, name);
    const w = this.width();
    const time = c.dim(local(nowMs(), "time").slice(0, 5));
    const head = (what: string, detail?: string) =>
      `${this.title()}${time} ${c.cyan("▸")} ${what}${detail ? `\n${c.dim(`        ${clip(oneLine(detail), w - 8)}`)}` : ""}`;
    const path = this.rel(str(input.file_path ?? input.path ?? input.notebook_path));
    switch (name.toLowerCase()) {
      case "bash": {
        const cmd = this.rel(str(input.command));
        const why = str(input.description).trim();
        return why ? head(why, `$ ${cmd}`) : head(c.dim("$ ") + clip(oneLine(cmd), w - 12));
      }
      case "read": {
        const range =
          input.offset || input.limit
            ? ` (lines ${Number(input.offset ?? 1)}–${Number(input.offset ?? 1) + Number(input.limit ?? 0)})`
            : "";
        return head(`Read ${path || "a file"}${range}`);
      }
      case "edit":
      case "multiedit": {
        const edits = Array.isArray(input.edits)
          ? (input.edits as { old_string?: string; new_string?: string }[])
          : [input as { old_string?: string; new_string?: string }];
        const minus = edits.reduce((n, e) => n + lines(str(e.old_string)).length, 0);
        const plus = edits.reduce((n, e) => n + lines(str(e.new_string)).length, 0);
        const first = edits[0]?.new_string ? oneLine(str(edits[0].new_string)) : "";
        return head(`Edit ${path} ${c.green(`+${plus}`)} ${c.red(`−${minus}`)}`, first || undefined);
      }
      case "write":
        return head(`Write ${path} (${lines(str(input.content)).length} lines)`);
      case "grep":
        return head(
          `Search for ${c.yellow(clip(str(input.pattern), 60))}${path ? ` in ${path}` : ""}${input.glob ? ` (${str(input.glob)})` : ""}`,
        );
      case "glob":
      case "find":
        return head(`Find files ${c.yellow(str(input.pattern ?? input.query))}${path ? ` in ${path}` : ""}`);
      case "ls":
        return head(`List ${path || "."}`);
      case "webfetch":
        return head(`Read ${str(input.url)}`, str(input.prompt) || undefined);
      case "websearch":
        return head(`Search the web: ${str(input.query)}`);
      case "todowrite":
        return this.plan((input.todos as Todo[]) ?? []);
      case "task":
      case "agent":
        return head(`Hand off to a helper: ${str(input.description)}`, str(input.prompt) || undefined);
      default: {
        const arg = str(input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query);
        return head(`${name}${arg ? ` ${clip(oneLine(this.rel(arg)), w - name.length - 12)}` : ""}`);
      }
    }
  }

  /** The agent's own plan (Claude Code's todo list), as a checklist whenever it changes. */
  plan(todos: Todo[]): string {
    if (!todos.length) return "";
    const mark = (s?: string) => (s === "completed" ? c.green("✓") : s === "in_progress" ? c.yellow("▶") : c.dim("○"));
    return [
      "",
      c.bold("  Plan"),
      ...todos.map((t) => `   ${mark(t.status)} ${t.status === "in_progress" ? (t.activeForm ?? t.content ?? "") : (t.content ?? "")}`),
    ].join("\n");
  }

  /** How a step went: ✓ or ✗ and the output line most worth seeing. Quiet for reads and plans, where the call says it all. */
  result(id: string | undefined, content: unknown, isError = false, name?: string): string | null {
    const tool = (name ?? (id ? this.names.get(id) : undefined) ?? "").toLowerCase();
    if (id) this.names.delete(id);
    if (!isError && ["read", "todowrite", "glob", "find", "ls", "write", "edit", "multiedit"].includes(tool)) return null;
    const text = resultText(content);
    const all = lines(text.replace(/\x1b\[[0-9;]*m/g, ""));
    const w = this.width() - 10;
    if (isError) {
      const why = all.find((l) => /error|denied|refused|fatal|failed|not allowed|blocked/i.test(l)) ?? all[0] ?? "failed";
      return `        ${c.red("✗")} ${c.red(clip(oneLine(why), w))}`;
    }
    if (tool === "grep") return `        ${c.dim(`${all.length ? `${all.length} match${all.length === 1 ? "" : "es"}` : "no matches"}`)}`;
    if (!all.length) return `        ${c.green("✓")}`;
    // A failure inside a command that still exited 0 (a pipe to tail, `|| true`) is worth the red too.
    const bad = all.findLast((l) => PROBLEM.test(l));
    const shown = bad ?? (all.at(-1) as string);
    const more = all.length > 1 ? c.dim(` (${all.length} lines)`) : "";
    return `        ${bad ? c.yellow("!") : c.green("✓")} ${c.dim(clip(oneLine(shown), w - 12))}${more}`;
  }

  /** The last word: what the agent reported, how long it took and what it cost. */
  end(o: { final?: string; costUsd?: number; ok?: boolean }): string {
    const mins = ((nowMs() - this.t0) / 60_000).toFixed(1);
    const cost = o.costUsd ? `, $${o.costUsd.toFixed(2)}` : "";
    const tail = `${o.ok === false ? c.red("■ stopped") : c.green("■ finished")} after ${this.steps} steps in ${mins} min${cost}`;
    return ["", ...(o.final?.trim() ? [...wrap(inline(o.final.trim()), this.width(), "  "), ""] : []), tail].join("\n");
  }
}
