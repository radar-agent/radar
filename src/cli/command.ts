// A command: its name (the words that run it, `pr list`), its entries in `radar help`, the context it runs in, and
// `run`. One per file under src/cli/commands/, at the path its name spells (`radar pr list` is commands/pr/list.ts; a
// noun on its own, `radar pr`, is commands/pr.ts); commands/index.ts lists them all.
import type { TObject } from "typebox";
import { valueNext } from "../lib/argv.ts";
import type { Level } from "../lib/log.ts";
import { point } from "../lib/modules.ts";
import type { Args } from "./args.ts";
import { type Ctx, openCtx } from "./context.ts";

export type Result = number | Promise<number>;

/** The process a command runs as (its name in the logs and in ps) and how much of its log reaches the terminal
 *  (default warn). The dispatcher opens this context before the command runs (src/cli/context.ts). */
export type Context = { proc: string; console?: Level | "off" };

type Common = {
  /** The words that run it: `now`, `pr list`, `models server add`. */
  name: string;
  /** Other names that run it: a verb's other spelling (`stream ls`), or one word that's another spelling of a noun
   *  (`machines`), which its verbs take too (`radar machines list`). */
  aliases?: string[];
  /** Its entries in `radar help`, each as shown there without the section's two-space indent (columns included). Where
   *  each goes is src/cli/help.ts's sections. A command documented on another's line (`radar pr drop`) has none. */
  help?: string | string[];
  /** On purpose not in `radar help`: Radar runs it itself (a tab, a hook, a harness), or it's an alias. */
  hidden?: true;
  /** A command made from a definition elsewhere (a service's action): `radar help` places its entries at the end of
   *  the section with this id, instead of by name in SECTIONS. */
  group?: string;
  /** When it's this command only if the words after its name fit (`radar ask escalate <ask-…>`); otherwise the
   *  shorter name runs them (`radar ask escalate this?` asks a question). */
  accepts?: (pos: string[]) => boolean;
  /** The flags it takes, when it says: the dispatcher refuses any other (besides --help and --profile), with this list
   *  and `unknownFlag`'s pointer, so a flag it would ignore can't make its output look like an answer. */
  flags?: readonly string[];
  /** What to say about a flag it doesn't take: where that's done instead. */
  unknownFlag?: string;
  /** The command as a typed tool an agent may call instead of typing it (src/tools/): an accelerator, never the only
   *  way. Optional; without the tools module it's unused, and agents type the command as before. */
  tool?: CommandTool;
  /** Its free-text arguments: data it stores or sends (a handoff, a note's body, a question), never run or read as a
   *  path, so the policy doesn't read a command or a path in them as one (src/policy/text.ts). `flags`: flags whose
   *  value is text; `pos`: its words after its name, from this index on. Flags whose value is prose in any program
   *  (--why, --body, --brief, --title, --description, --handoff, …) count without saying. */
  text?: { flags?: readonly string[]; pos?: number };
};

/** A command's arguments as a schema: each property a flag (`--name value`; true for a bare flag, an array for a
 *  repeated one), except those in `pos`, which are its words, in that order. `doc` is what the model reads. */
export type CommandTool = { doc: string; params: TObject; pos?: string[] };

/** Why `a`'s flags don't fit command `c`, or null: only for a command that lists the flags it takes. */
export function badFlags(c: Pick<Common, "name" | "flags" | "unknownFlag">, a: Args): string | null {
  if (!c.flags) return null;
  const known = new Set([...c.flags, "help", "profile"]);
  const bad = [...a.flags.keys()].filter((k) => !known.has(k));
  if (!bad.length) return null;
  const takes = c.flags.length ? `it takes ${c.flags.map((f) => `--${f}`).join(", ")}` : "it takes no flags";
  return `radar ${c.name} doesn't take ${bad.map((f) => `--${f}`).join(", ")}: ${takes}${c.unknownFlag ? `. ${c.unknownFlag}` : ""}`;
}

/** Opened before it runs. */
type WithContext = Common & { context: Context; run: (c: Ctx, a: Args) => Result };
/** It opens what it needs itself, if anything. */
type OwnContext = Common & { context: null; run: (a: Args) => Result };

/** `run` gets the words after the command's name (a.pos) and every flag. */
export type Command = WithContext | OwnContext;

// Overloads, so a `run` that takes only the context (`run: (c) => …`) is still typed.
export function defineCommand(c: WithContext): Command;
export function defineCommand(c: OwnContext): Command;
export function defineCommand(c: Command): Command {
  return c;
}

/** Runs a command the way the dispatcher does: its context opened first. Also for a command that goes on to another
 *  (`radar init` offering `radar meet`). */
export const invoke = (c: Command, a: Args): Result => (c.context ? c.run(openCtx(c.context.proc, c.context.console), a) : c.run(a));

/** Runs a command in a context already open: for a noun on its own that does what one of its verbs does (`radar pr`
 *  is `radar pr list`). */
export const runIn = (c: Command, ctx: Ctx, a: Args): Result => (c.context ? c.run(ctx, a) : c.run(a));

/** The command `pos` names, and the words after its name: the longest name that matches (a noun's other spelling
 *  counts for its verbs), or null for none. */
export function resolve(commands: readonly Command[], pos: string[]): { command: Command; pos: string[] } | null {
  const byName = new Map<string, Command>();
  // The root command (`radar` alone, named "") is what no words run; it's never matched.
  for (const c of commands) if (c.name) for (const n of [c.name, ...(c.aliases ?? [])]) byName.set(n, c);
  const words = [...pos];
  const noun = byName.get(words[0] ?? "");
  if (noun && !noun.name.includes(" ")) words[0] = noun.name;
  for (let n = words.length; n > 0; n--) {
    const command = byName.get(words.slice(0, n).join(" "));
    if (command && (!command.accepts || command.accepts(pos.slice(n)))) return { command, pos: pos.slice(n) };
  }
  return null;
}

/** Commands modules add (src/lib/modules.ts). Each sets `group`, the `radar help` section its entries go at the end of. */
export const MODULE_COMMANDS = point<Command>("commands");

/** Which of a command line's words (those after `radar`) are free text its command declares (`text`), read the way
 *  `parse` and `resolve` read them: for the policy (src/policy/text.ts). */
export function textWords(commands: readonly Command[], argv: string[]): boolean[] {
  const text = argv.map(() => false);
  const scan = (declared?: ReadonlySet<string>) => {
    const pos: number[] = [];
    const values: { flag: string; at: number }[] = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i] as string;
      if (a === "--") {
        for (let j = i + 1; j < argv.length; j++) pos.push(j);
        break;
      }
      const v = valueNext(argv, i, declared);
      if (v) {
        if (a.includes("=")) values.push({ flag: v.flag, at: i });
        else if (v.next) values.push({ flag: v.flag, at: ++i });
      } else if (a === "-p" && argv[i + 1]) i++;
      else if (a !== "-f") pos.push(i);
    }
    return {
      pos,
      values,
      r: resolve(
        commands,
        pos.map((i) => argv[i] as string),
      ),
    };
  };
  // Read again with the flags the command declares as text, which take their next word whatever it looks like.
  const first = scan();
  const { pos, values, r } = first.r?.command.text?.flags?.length ? scan(new Set(first.r.command.text.flags)) : first;
  const decl = r?.command.text;
  if (!r || !decl) return text;
  if (decl.pos !== undefined) for (const i of pos.slice(pos.length - r.pos.length + decl.pos)) text[i] = true;
  for (const v of values) if (decl.flags?.includes(v.flag)) text[v.at] = true;
  return text;
}
