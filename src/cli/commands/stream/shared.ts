// What the `radar stream` verbs share: their flags as a stream's fields, and how a stream is shown (src/tasks/streams.ts,
// its autonomy and holds src/tasks/autonomy.ts).

import { nowMs } from "../../../lib/time.ts";
import { slotsOf } from "../../../pool/pool.ts";
import type { Record_ } from "../../../resources/registry.ts";
import { autonomyLine, autonomyOf, holdOf, holdText, parseLevel } from "../../../tasks/autonomy.ts";
import { starvedText, streamStates } from "../../../tasks/drive.ts";
import { GENERAL, listStreams, type Stream, type StreamMatch, streamCounts, streamWarnings } from "../../../tasks/streams.ts";
import { readyTickets } from "../../../tasks/tickets.ts";
import { type Args, bool, flag, flags, needInt, UsageError } from "../../args.ts";
import type { Ctx } from "../../context.ts";
import { out } from "../../output.ts";

const list = (a: Args, k: string) => (flag(a, k) === "none" ? [] : flags(a, k));

/** How far it drives its own work: --autonomy (0-3 or off|ask|queue|plan) with --why; the person's --autonomy-max, --pin,
 *  --unpin. */
export function autonomyInput(a: Args): Record_ {
  const i: Record_ = {};
  if (a.flags.has("autonomy")) i.autonomy = parseLevel(flag(a, "autonomy"));
  if (a.flags.has("autonomy-max")) i.autonomy_max = parseLevel(flag(a, "autonomy-max"), "--autonomy-max");
  if (bool(a, "pin") && bool(a, "unpin")) throw new UsageError("--pin or --unpin, not both");
  if (bool(a, "pin")) i.pinned = true;
  if (bool(a, "unpin")) i.pinned = false;
  if (a.flags.has("why")) i.why = flag(a, "why");
  return i;
}

/** The flags given as the stream's fields, on top of `base` (a list flag replaces that list; none clears it). */
export function streamInput(a: Args, base: Stream | null): Record_ {
  const i: Record_ = autonomyInput(a);
  for (const k of ["title", "reserve", "priority"]) if (a.flags.has(k)) i[k] = flag(a, k);
  // What it's for and the next checkable step: one line each; none clears one.
  for (const [f, k] of [
    ["goal", "goal"],
    ["milestone", "milestone"],
    ["done-when", "done_when"],
  ] as const)
    if (a.flags.has(f)) i[k] = flag(a, f) === "none" ? "" : flag(a, f);
  if (a.flags.has("cap")) i.cap = flag(a, "cap") === "none" ? "" : flag(a, "cap");
  if (a.flags.has("land")) i.land = flag(a, "land") === "none" ? "" : flag(a, "land");
  if (a.flags.has("land-by")) i.land_by = flag(a, "land-by") === "none" ? "" : flag(a, "land-by");
  if (a.flags.has("default-base")) i.default_base = flag(a, "default-base") === "none" ? "" : flag(a, "default-base");
  if (a.flags.has("lend")) i.lend = String(bool(a, "lend"));
  if (a.flags.has("on-demand")) i.on_demand = String(bool(a, "on-demand"));
  const match: StreamMatch = { ...(base?.match ?? {}) };
  let matched = false;
  for (const [f, k] of [
    ["base", "bases"],
    ["epic", "epics"],
    ["repo", "repos"],
    ["title-match", "titles"],
  ] as const)
    if (a.flags.has(f)) {
      matched = true;
      const v = f === "title-match" ? (flag(a, f) === "none" ? [] : (a.flags.get(f) ?? [])) : list(a, f);
      if (v.length) match[k] = v;
      else delete match[k];
    }
  if (matched) i.match = JSON.stringify(match);
  if (a.flags.has("checkouts")) {
    const co: Record<string, number> = {};
    for (const p of list(a, "checkouts")) {
      const [repo, n] = p.split("=");
      if (!repo || !n) throw new UsageError(`--checkouts is repo=N[,repo=N] (or none), not ${p}`);
      co[repo] = needInt(n, `checkouts in ${repo}`);
    }
    i.checkouts = JSON.stringify(co);
  }
  return i;
}

/** A stream just made or changed: its warnings on stderr, then the stream. */
export function said(c: Ctx, r: Record_): number {
  for (const w of (r.warnings as string[] | undefined) ?? []) process.stderr.write(`warning: ${w}\n`);
  return printStreams(c, [String(r.id)]);
}

/** Each stream (or those named) with what it holds and uses, then General. */
export function printStreams(c: Ctx, only?: string[]): number {
  const all = listStreams(c.db);
  const count = streamCounts(c.db, new Set(readyTickets(c.db, nowMs()).map((t) => t.id)), all);
  const slots = slotsOf(c.db);
  const held = (s: string | null, repo: string) => slots.filter((x) => (x.stream ?? null) === s && x.repo === repo);
  const drive = streamStates(c.db, c.cfg);
  const lines: string[] = [];
  for (const s of all.filter((x) => !only || only.includes(x.name))) {
    const n = count.get(s.name) ?? { running: 0, ready: 0, open: 0 };
    const m = s.match;
    const matches = [
      ...(m.bases ?? []).map((b) => `base ${b}`),
      ...(m.epics ?? []).map((e) => `epic ${e}`),
      ...(m.repos ?? []).map((r) => `repo ${r}`),
      ...(m.titles ?? []).map((t) => `titles /${t}/i`),
      `label stream:${s.name}`,
    ];
    const co = Object.entries(s.checkouts).map(([r, k]) => `${r} ${held(s.name, r).filter((x) => x.state === "leased").length}/${k}`);
    const st = drive.states.find((x) => x.stream?.name === s.name);
    lines.push(
      `${s.name}${s.title ? `  ${s.title}` : ""}`,
      ...(s.held_since !== null ? [`  HELD: ${holdText(s)} (radar stream resume ${s.name})`] : []),
      ...(s.goal ? [`  goal: ${s.goal}`] : []),
      ...(s.milestone ? [`  milestone: ${s.milestone}${s.done_when ? ` · done when ${s.done_when}` : ""}`] : []),
      `  autonomy: ${autonomyLine(autonomyOf(c.cfg, s))}`,
      `  workers: ${n.running} running · reserve ${s.reserve}${s.cap !== null ? ` · cap ${s.cap}` : ""}${s.lend ? " · lends when idle" : ""}${s.priority ? ` · priority ${s.priority}` : ""}${s.on_demand ? " · on demand (never planned)" : ""}`,
      `  checkouts: ${co.length ? `${co.join(", ")} in use` : "none reserved"}${s.default_base ? ` · new work from ${s.default_base}` : ""}${s.land ? ` · lands ${s.land}` : ""}`,
      `  tickets: ${n.open} open, ${n.ready} ready · matches ${matches.join(", ")}`,
      ...(st?.starved ? [`  starved: ${starvedText(st, c.cfg)}`] : []),
    );
    for (const w of streamWarnings(c.db, s, all)) lines.push(`  warning: ${w}`);
  }
  if (!only || only.includes(GENERAL)) {
    const g = count.get(null) ?? { running: 0, ready: 0, open: 0 };
    const reserved = all.reduce((k, s) => k + s.reserve, 0);
    const h = holdOf(c.cfg, null);
    lines.push(
      `general  everything no stream matches`,
      ...(h.held_since !== null ? [`  HELD: ${holdText(h)} (radar stream resume general)`] : []),
      `  autonomy: ${autonomyLine(autonomyOf(c.cfg, null))}`,
      `  workers: ${g.running} running · ${c.cfg.maxWorkers - reserved} of ${c.cfg.maxWorkers} (the rest reserved)`,
      `  tickets: ${g.open} open, ${g.ready} ready`,
    );
    if (!all.length)
      lines.unshift("(no streams: everything is General's. radar stream new <name> --base <trunk> --reserve 1 --checkouts <repo>=1)");
  }
  return out(lines.join("\n"));
}
