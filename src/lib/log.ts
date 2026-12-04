// Structured logging. Every process writes one JSON object per line to <home>/logs/<proc>.jsonl and a readable line
// to stderr, so the conductor's tab shows what it's doing and `radar logs` can filter and follow everything.
//
// Fields are stable and flat so they're easy to grep, jq and (later) show in the UI:
//   ts, level, proc, pid, event (dotted, e.g. "pool.lease"), msg, plus context: task, repo, slot, ms, err, ...

import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { redact, redactValue } from "./redact.ts";
import { iso, local } from "./time.ts";

export type Level = "debug" | "info" | "warn" | "error";
export type Fields = Record<string, string | number | boolean | null | undefined>;
export type Entry = { ts: string; level: Level; proc: string; pid: number; event: string; msg: string } & Fields;

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const COLOR: Record<Level, string> = { debug: "\x1b[90m", info: "\x1b[36m", warn: "\x1b[33m", error: "\x1b[31m" };

/** Rotate a log once it passes this size, keeping `KEEP` old files. */
const MAX_BYTES = 10 * 2 ** 20;
const KEEP = 3;

export type Logger = {
  debug(event: string, msg: string, f?: Fields): void;
  info(event: string, msg: string, f?: Fields): void;
  warn(event: string, msg: string, f?: Fields): void;
  error(event: string, msg: string, f?: Fields): void;
  /** A logger whose entries all carry `f`. */
  with(f: Fields): Logger;
};

export type LogOpts = {
  dir: string | null;
  proc: string;
  /** Minimum level printed to stderr (the file gets everything from `debug`). */
  console?: Level | "off";
  color?: boolean;
};

export function createLogger(o: LogOpts, base: Fields = {}): Logger {
  const file = o.dir ? join(o.dir, `${o.proc}.jsonl`) : null;
  if (o.dir) mkdirSync(o.dir, { recursive: true });
  const consoleLevel = o.console ?? "info";
  const color = o.color ?? Boolean(process.stderr.isTTY);
  const write = (level: Level, event: string, msg: string, f: Fields = {}) => {
    // Nothing Radar logs keeps a secret: known vault values become their names, token shapes are masked.
    const e: Entry = { ts: iso(), level, proc: o.proc, pid: process.pid, event, msg: redact(msg), ...base, ...redactValue(f) };
    if (file) {
      rotate(file);
      appendFileSync(file, `${JSON.stringify(e)}\n`);
    }
    if (consoleLevel !== "off" && ORDER[level] >= ORDER[consoleLevel]) process.stderr.write(`${pretty(e, color)}\n`);
  };
  return {
    debug: (ev, m, f) => write("debug", ev, m, f),
    info: (ev, m, f) => write("info", ev, m, f),
    warn: (ev, m, f) => write("warn", ev, m, f),
    error: (ev, m, f) => write("error", ev, m, f),
    with: (f) => createLogger(o, { ...base, ...f }),
  };
}

function rotate(file: string): void {
  if (!existsSync(file) || statSync(file).size < MAX_BYTES) return;
  for (let i = KEEP - 1; i >= 1; i--) if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
  renameSync(file, `${file}.1`);
}

const CORE = new Set(["ts", "level", "proc", "pid", "event", "msg"]);

/** One human-readable line: `12:03:04 INFO  conductor pool.lease  leased slot-2 for rd-a1b2  task=rd-a1b2 ms=812`. */
export function pretty(e: Entry, color = false): string {
  let time = e.ts.slice(11, 19);
  try {
    time = local(Temporal.Instant.from(e.ts).epochMilliseconds, "time"); // your clock, not UTC
  } catch {}
  const lvl = e.level.toUpperCase().padEnd(5);
  const extra = Object.entries(e)
    .filter(([k, v]) => !CORE.has(k) && v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
  const c = color ? COLOR[e.level] : "";
  const dim = color ? "\x1b[90m" : "";
  const reset = color ? "\x1b[0m" : "";
  return `${dim}${time}${reset} ${c}${lvl}${reset} ${e.proc} ${c}${e.event}${reset}  ${e.msg}${extra ? `  ${dim}${extra}${reset}` : ""}`;
}

/** A logger that only prints (no file): for tests and for commands run before a home exists. */
export const consoleLogger = (proc: string, level: Level | "off" = "info") => createLogger({ dir: null, proc, console: level });

const logFiles = (dir: string) =>
  readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => join(dir, f));
const parseLines = (text: string): Entry[] =>
  text
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Entry];
      } catch {
        return [];
      }
    });
const byTime = (x: Entry, y: Entry) => x.ts.localeCompare(y.ts);

/** Every entry in the logs folder, oldest first (`radar logs`). */
export const readLogs = (dir: string): Entry[] =>
  logFiles(dir)
    .flatMap((f) => parseLines(readFileSync(f, "utf8")))
    .sort(byTime);

/** What's written to the logs from now on, as it comes (every half second, oldest first); never returns. */
export async function followLogs(dir: string, fresh: (entries: Entry[]) => void): Promise<never> {
  const offsets = new Map(logFiles(dir).map((f) => [f, statSync(f).size]));
  for (;;) {
    await new Promise((r) => setTimeout(r, 500));
    const found: Entry[] = [];
    for (const f of logFiles(dir)) {
      const size = statSync(f).size;
      const from = offsets.get(f) ?? 0;
      if (size < from) offsets.set(f, 0); // rotated
      if (size <= (offsets.get(f) ?? 0)) continue;
      const fd = openSync(f, "r");
      const buf = Buffer.alloc(size - (offsets.get(f) ?? 0));
      readSync(fd, buf, 0, buf.length, offsets.get(f) ?? 0);
      closeSync(fd);
      offsets.set(f, size);
      found.push(...parseLines(buf.toString("utf8")));
    }
    fresh(found.sort(byTime));
  }
}
