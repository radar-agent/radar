// A command line's words and flags (read by src/lib/argv.ts), and the small readers every command uses on them.
import { existsSync, readFileSync } from "node:fs";
import { type Args, flag } from "../lib/argv.ts";
import { durationMs, nowMs } from "../lib/time.ts";

export { type Args, bool, flag, parse } from "../lib/argv.ts";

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

export const flags = (a: Args, k: string) =>
  (a.flags.get(k) ?? [])
    .flatMap((v) => v.split(","))
    .map((s) => s.trim())
    .filter(Boolean);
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
