// A command line's words and flags: how every `radar` command reads its argv (src/cli/args.ts builds on this), and how
// Radar reads a command it finds written down instead of run (a `radar done` in an agent's reply). No dependencies:
// `--flag value`, `--flag=value`, a bare `--flag` (true), repeated flags (each value kept), `--` (the rest are words),
// `-f` (--follow) and `-p <profile>`.

/** The words (`pos`: for a command, the ones after its name) and the flags, each with every value it was given. */
export type Args = { pos: string[]; flags: Map<string, string[]> };

export function parse(argv: string[]): Args {
  const pos: string[] = [];
  const flags = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--") {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
      const next = argv[i + 1];
      let v = inline;
      if (v === undefined) {
        if (next !== undefined && !next.startsWith("--")) {
          i++;
          v = next;
        } else v = "true";
      }
      flags.set(k, [...(flags.get(k) ?? []), v]);
    } else if (a === "-f") flags.set("follow", ["true"]);
    else if (a === "-p" && argv[i + 1]) flags.set("profile", [argv[++i] as string]);
    else pos.push(a);
  }
  return { pos, flags };
}

export const flag = (a: Args, k: string) => a.flags.get(k)?.at(-1);
export const bool = (a: Args, k: string) => a.flags.has(k) && flag(a, k) !== "false";
