// A PR's stream hold: which stream a PR's work is in, whether that stream is held, and whether the hold stops its
// rounds (only a hold with --all does: src/tasks/autonomy.ts startBlock). Shown wherever a PR's waiting text is.
import type { Db } from "../data/db.ts";
import type { PrRow } from "../data/tables/prs.ts";
import type { Config } from "../lib/config.ts";
import { holdLine, holdOf } from "../tasks/autonomy.ts";
import { GENERAL, listStreams, type Stream, streamOf } from "../tasks/streams.ts";
import { getTicket } from "../tasks/tickets.ts";

export type PrHold = {
  /** The stream's name (`general`: General). */
  stream: string;
  why: string;
  since: number;
  until: number | null;
  /** Held with --all: everything stops, this PR's rounds included. */
  all: boolean;
  by: string | null;
  /** The hold stops this PR's rounds: held with --all, and the PR is open. */
  stops: boolean;
  /** "held: stream x until 00:00 — why". */
  line: string;
};

/** The hold on the stream an open PR's work is in, or null. */
export function prHold(
  db: Db,
  cfg: Pick<Config, "generalHold">,
  row: Pick<PrRow, "key" | "ticket" | "repo" | "base_ref" | "title" | "state">,
  streams: Stream[] = listStreams(db),
): PrHold | null {
  if (row.state !== "OPEN") return null;
  const t = row.ticket ? getTicket(db, row.ticket) : null;
  const name = streamOf(db, t ?? { id: `pr:${row.key}`, title: row.title, repo: row.repo, base: row.base_ref }, streams).stream;
  const s = name ? (streams.find((x) => x.name === name) ?? null) : null;
  const h = holdOf(cfg, s);
  if (h.held_since === null) return null;
  return {
    stream: name ?? GENERAL,
    why: h.held_why ?? "",
    since: h.held_since,
    until: h.held_until,
    all: h.held_all,
    by: h.held_by,
    stops: h.held_all,
    line: holdLine(name, h),
  };
}

/** A PR's waiting text with the hold named first when the hold stops its rounds. */
export const heldWaiting = (hold: PrHold | null, waiting: string): string => (hold?.stops ? `${hold.line} · ${waiting}` : waiting);
