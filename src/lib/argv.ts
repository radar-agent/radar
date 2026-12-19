// A command line's words and flags: how every `radar` command reads its argv (src/cli/args.ts builds on this), and how
// Radar reads a command it finds written down instead of run (a `radar done` in an agent's reply). No dependencies:
// `--flag value`, `--flag=value`, a bare `--flag` (true), repeated flags (each value kept), `--` (the rest are words),
// `-f` (--follow) and `-p <profile>`.

/** The words (`pos`: for a command, the ones after its name) and the flags, each with every value it was given. */
export type Args = { pos: string[]; flags: Map<string, string[]> };

/** Whether a word is a flag: `--name` or `--name=value`, the name one word of letters, digits, `-` and `_`. Any other
 *  word starting with `--` (`--why "--input now arrives typed"`) is a value, so prose after a flag is never read as one. */
export const isFlag = (w: string): boolean => /^--[A-Za-z0-9][\w-]*(=|$)/.test(w);

/** Flags whose value is prose in any program: a commit's message, a PR's body, a note's, a reason. Such a flag takes
 *  the next word as its value whatever it looks like (`--why "--force"`), as does a flag a command declares as text. */
export const PROSE_FLAGS: ReadonlySet<string> = new Set([
  "body",
  "brief",
  "title",
  "why",
  "message",
  "text",
  "note",
  "description",
  "summary",
  "handoff",
  "question",
  "answer",
]);

/** Whether `--k` takes the next word as its value, whatever it looks like: a prose flag, or one of `values`. */
export const takesValue = (k: string, values?: ReadonlySet<string>): boolean => PROSE_FLAGS.has(k) || Boolean(values?.has(k));

/** The flag a word names, and whether its value is the next word: `--k` (the next word, if any, unless it's a flag
 *  and `--k` takes no value whatever it looks like), never `--k=v`, `--` or a word that isn't a flag. */
export function valueNext(argv: readonly string[], i: number, values?: ReadonlySet<string>): { flag: string; next: boolean } | null {
  const a = argv[i] as string;
  if (!isFlag(a)) return null;
  const flag = a.slice(2).split("=")[0] as string;
  const next = argv[i + 1];
  if (a.includes("=") || next === undefined || next === "--") return { flag, next: false };
  return { flag, next: takesValue(flag, values) || !isFlag(next) };
}

/** `values`: flags of the command being parsed that take the next word as their value whatever it looks like. */
export function parse(argv: string[], o: { values?: ReadonlySet<string> } = {}): Args {
  const pos: string[] = [];
  const flags = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--") {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (isFlag(a)) {
      const [k, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
      let v = inline;
      if (v === undefined) v = valueNext(argv, i, o.values)?.next ? (argv[++i] as string) : "true";
      flags.set(k, [...(flags.get(k) ?? []), v]);
    } else if (a === "-f") flags.set("follow", ["true"]);
    else if (a === "-p" && argv[i + 1]) flags.set("profile", [argv[++i] as string]);
    else pos.push(a);
  }
  return { pos, flags };
}

export const flag = (a: Args, k: string) => a.flags.get(k)?.at(-1);
export const bool = (a: Args, k: string) => a.flags.has(k) && flag(a, k) !== "false";
