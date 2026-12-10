// A command line's words and flags, and the small readers every command uses on them. No dependencies: `--flag value`,
// `--flag=value`, a bare `--flag` (true), repeated flags (each value kept), `--` (the rest are words), `-f` (--follow)
// and `-p <profile>`.
import { existsSync, readFileSync } from "node:fs";
import { durationMs, nowMs } from "../lib/time.ts";

/** What the person typed wrong: shown with a pointer to `radar help`, and the command exits 2. `section`: a section of
 *  `radar help` to show after the message (its id in src/cli/help.ts), the commands it was close to. */
export class UsageError extends Error {
  override name = "UsageError";
  section?: string;
  constructor(message: string, section?: string) {
    super(message);
    if (section) this.section = section;
  }
}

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

/** Flags that remember which of them were read: a command that never reads a flag it was given ignored it
 *  (`ignoredFlags`), which the dispatcher says, so a filter it doesn't take can't make its output look like an answer. */
export class ReadFlags extends Map<string, string[]> {
  readonly read = new Set<string>();
  private all = false;
  override get(k: string) {
    this.read.add(k);
    return super.get(k);
  }
  override has(k: string) {
    this.read.add(k);
    return super.has(k);
  }
  override entries() {
    this.all = true;
    return super.entries();
  }
  override keys() {
    this.all = true;
    return super.keys();
  }
  override values() {
    this.all = true;
    return super.values();
  }
  override forEach(fn: (v: string[], k: string, m: Map<string, string[]>) => void, self?: unknown) {
    this.all = true;
    super.forEach(fn, self);
  }
  override [Symbol.iterator]() {
    this.all = true;
    return super[Symbol.iterator]();
  }
  /** Forgets what was read so far (the dispatcher's own checks read them all). */
  reset(): void {
    this.read.clear();
    this.all = false;
  }
  /** The flags given that nothing read. Every one counts as read once something went through them all. */
  ignored(): string[] {
    if (this.all) return [];
    return [...super.keys()].filter((k) => !this.read.has(k));
  }
}

export const flag = (a: Args, k: string) => a.flags.get(k)?.at(-1);
export const flags = (a: Args, k: string) =>
  (a.flags.get(k) ?? [])
    .flatMap((v) => v.split(","))
    .map((s) => s.trim())
    .filter(Boolean);
export const bool = (a: Args, k: string) => a.flags.has(k) && flag(a, k) !== "false";
export const need = (v: string | undefined, what: string): string => {
  if (!v) throw new UsageError(`missing ${what}`);
  return v;
};
export const int = (v: string | undefined, what: string): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new UsageError(`${what} must be a whole number`);
  return n;
};

export const needInt = (v: string | undefined, what: string): number => {
  const n = int(v, what);
  if (n === undefined) throw new UsageError(`missing ${what}`);
  return n;
};

/** `--some-flag v` -> { some_flag: "v" }: every flag except the CLI's own becomes a field. */
export function inputFrom(a: Args, skip: string[] = []): Record<string, string> {
  const own = new Set(["json", ...skip]);
  const input: Record<string, string> = {};
  for (const [k, vs] of a.flags) if (!own.has(k)) input[k.replace(/-/g, "_")] = vs.at(-1) as string;
  return input;
}

/** The flags named, those given, as fields of the same name. */
export const pickFlags = (a: Args, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => a.flags.has(k)).map((k) => [k, flag(a, k) as string]));

/** A --since value (24h, 7d, 90m, an ISO duration, or all) as the epoch ms it starts at. */
export function sinceFlag(s: string): number {
  if (s === "all") return 0;
  try {
    return nowMs() - durationMs(/^P/i.test(s) ? s.toUpperCase() : /d$/i.test(s) ? `P${s.toUpperCase()}` : `PT${s.toUpperCase()}`);
  } catch {
    throw new UsageError("--since takes a duration (24h, 7d, 90m) or all");
  }
}

/** A file's text, or stdin's for `-`. */
export const readInput = (p: string) => {
  if (p === "-") return readFileSync(0, "utf8");
  if (!existsSync(p)) throw new UsageError(`no file ${p}`);
  return readFileSync(p, "utf8");
};
