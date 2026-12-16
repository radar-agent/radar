// A tracker is where a repo's team tracks its work as issues (Linear, GitHub issues, Jira). This is what Radar needs from
// each; everything that knows how one works is its adapter in src/trackers/<name>/, listed in index.ts. Nothing outside
// an adapter branches on a tracker's name: callers ask the adapter.

import type { Db } from "../data/db.ts";
import type { Home } from "../lib/home.ts";

/** Where an issue is in its tracker's workflow, in Radar's words. */
export type IssueState = "open" | "started" | "review" | "done" | "cancelled";
/** Done and cancelled: nothing more happens to it. */
export const finished = (s: IssueState) => s === "done" || s === "cancelled";

export type Issue = {
  /** Its reference as people write it: ENG-123. */
  key: string;
  title: string;
  url: string | null;
  state: IssueState;
  /** Its parent's key, when it has one. */
  parent: string | null;
  /** Its children, each with whether it's finished (done or cancelled). */
  children: { key: string; finished: boolean }[];
};

/** Where a new issue goes, as the repo's tracker setting names it (radar tracker set). */
export type Place = { team: string; project: string | null; milestone: string | null };

/** What an adapter is given: the vault (Radar's credentials) is read through these. */
export type TrackerCtx = { db: Db; home: Home };

/** A change in the tracker that should follow Radar's work: a PR opened for it, its PR merged. */
export type Move = "review" | "done";

export type Tracker = {
  name: string;
  label: string;
  /** What `--team` names in it, for help and errors: "a team's key (ENG)". */
  team: string;
  /** Its own references as people paste them (ENG-123, eng-123, the issue's URL), as the issue's key; null when it isn't one. */
  parse(ref: string): string | null;
  /** The issue, through Radar's credential. Throws when it can't be read. */
  lookup(c: TrackerCtx, key: string): Promise<Issue>;
  /** Files a new issue at `place`. */
  create(c: TrackerCtx, place: Place, o: { title: string; description: string }): Promise<Issue>;
  /** Records a relation between two of its issues: `a` blocks `b`, or `a` is `b`'s parent. */
  relate(c: TrackerCtx, a: string, kind: "blocks" | "parent", b: string): Promise<void>;
  /** Moves an issue forward (never back: one already finished stays as it is). */
  move(c: TrackerCtx, key: string, to: Move): Promise<void>;
  /** The PR title that names the issue as the tracker links it. Default: `ENG-123: <title>`. */
  title?: (key: string, title: string) => string;
  /** The line of a PR's body that links the issue: one that closes it on merge, or one that only names it. Default:
   *  `Closes ENG-123`, `Part of ENG-123`. */
  link?: (key: string, closes: boolean) => string;
};

export class TrackerError extends Error {
  override name = "TrackerError";
}

export const titleFor = (t: Tracker, key: string, title: string): string => (t.title ? t.title(key, title) : `${key}: ${title}`);
export const linkFor = (t: Tracker, key: string, closes: boolean): string =>
  t.link ? t.link(key, closes) : `${closes ? "Closes" : "Part of"} ${key}`;
