// Radar's commands that declare `tool` (src/cli/command.ts): typed arguments, the `radar …` words they make, and the
// judgement of that command line as a given role's own shell command. Shared by everything that runs a command from
// typed arguments (the tools module's MCP server, a workflow's core/command node), so each is held to exactly what the
// shell command would be.
import { Value } from "typebox/value";
import type { Db } from "../data/db.ts";
import { TOOL_GUARDS } from "../hook/guards.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { shq } from "../lib/self.ts";
import { type Call, decide } from "../policy/policy.ts";
import { loadRole } from "../roles/roles.ts";
import type { Command, CommandTool } from "./command.ts";
import { commands } from "./commands/index.ts";

export type Tooled = Command & { tool: CommandTool };

/** A command's tool name: its words joined by `_` (`pr show` is `pr_show`). */
export const toolName = (c: Pick<Command, "name">) => c.name.replace(/ /g, "_");

/** Every command offered as a tool. */
export const tooled = (): Tooled[] => commands().filter((c): c is Tooled => !!c.tool && !c.hidden);

/** A tooled command by its name (`ticket add`) or its tool name (`ticket_add`). */
export const tooledNamed = (name: string): Tooled | null => tooled().find((c) => c.name === name || toolName(c) === name) ?? null;

/** An argument's name: a word of letters, digits, `_` and `-`. */
const ARG_NAME = /^[A-Za-z][\w-]*$/;

/** The words after `radar` that a call's arguments make: the command's name, each flag as `--name=value` (so a value
 *  starting with `--` stays a value), then its words after `--`. */
export function argvOf(c: Tooled, args: Record<string, unknown>): string[] {
  const pos = c.tool.pos ?? [];
  const flags: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    if (pos.includes(k) || v === undefined || v === null || v === false) continue;
    // A name is one word: anything else would put words of its own on the command line.
    if (!ARG_NAME.test(k)) throw new Error(`${c.name} has no argument ${JSON.stringify(k)}`);
    const f = `--${k.replace(/_/g, "-")}`;
    if (v === true) flags.push(f);
    else for (const x of Array.isArray(v) ? v : [v]) flags.push(`${f}=${String(x)}`);
  }
  const words = pos.flatMap((k) => {
    const v = args[k];
    return v === undefined || v === null || v === "" ? [] : (Array.isArray(v) ? v : [v]).map(String);
  });
  return [...c.name.split(" "), ...flags, ...(words.length ? ["--", ...words] : [])];
}

/** A word as the shell would take it: quoted only when it must be. The policy reads quoted text as text, never as a
 *  command (a note that mentions `git push` isn't a push), so a command's own words stay bare for its rules to see. */
const word = (w: string) => (/^[\w./:=@%+,#-]+$/.test(w) ? w : shq(w));

/** The shell command a call's arguments make, as the policy reads it: a flag's name stays bare and only its value is
 *  quoted (--why='…'), as a person would type it. */
export function shellLine(c: Tooled, args: Record<string, unknown>): string {
  const shell = (w: string) => {
    const f = /^(--[\w-]+=)(.*)$/s.exec(w);
    return f ? `${f[1]}${word(f[2] as string)}` : word(w);
  };
  return `radar ${argvOf(c, args).map(shell).join(" ")}`;
}

/** Why arguments don't fit a command's schema, or null when they do. `partial`: only the arguments given are checked. */
export function argsProblem(c: Tooled, args: Record<string, unknown>, o: { partial?: boolean } = {}): string | null {
  const schema = c.tool.params;
  // Only the command's own arguments: an unknown name would reach the command line as a flag the schema never checked.
  const known = Object.keys((schema as { properties?: Record<string, unknown> }).properties ?? {});
  const unknown = Object.keys(args).filter((k) => !known.includes(k));
  if (unknown.length)
    return `${c.name} takes no ${unknown.map((k) => JSON.stringify(k)).join(", ")} (it takes ${known.join(", ") || "nothing"})`;
  const errors = [...Value.Errors(o.partial ? { ...schema, required: [] } : schema, args)];
  return errors.length
    ? errors
        .slice(0, 3)
        .map((e) => `${e.instancePath || "/"} ${e.message}`)
        .join("; ")
    : null;
}

/** A tooled command judged for `role`: the words after `radar` it runs, or why it doesn't run. Its arguments are
 *  checked against its schema, then its command line is judged by the policy and the modules' guards as that role's
 *  own shell command would be. */
export function judgeTooled(
  c: { db: Db; home: Home; cfg: Config },
  who: { role: string; actor: string; ticket: string | null; cwd: string },
  name: string,
  args: Record<string, unknown>,
): { argv: string[] } | { refused: string } {
  const t = tooledNamed(name);
  if (!t) return { refused: `no tool ${name}: run \`radar help\` in the shell` };
  const bad = argsProblem(t, args);
  if (bad) return { refused: `the arguments don't fit: ${bad}` };
  const role = loadRole(c.home, who.role);
  const call: Call = { tool: "bash", name: "Bash", input: { command: shellLine(t, args) }, cwd: who.cwd };
  let d = decide(call, role, c.home, { attribution: c.cfg.attribution });
  const gc = { db: c.db, cfg: c.cfg, role, actor: who.actor, ticket: who.ticket };
  for (const g of TOOL_GUARDS.list()) {
    if (!d.allow) break;
    const reason = g.check?.(call, gc);
    if (reason) d = { allow: false, reason };
  }
  return d.allow ? { argv: argvOf(t, args) } : { refused: `refused: ${d.reason}` };
}
