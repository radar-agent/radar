// A tracker is where a repo's team tracks its work as issues (Linear, GitHub issues, Jira). This is what Radar needs from
// each; everything that knows how one works is its adapter in src/trackers/<name>/, listed in index.ts. Nothing outside
// an adapter branches on a tracker's name: callers ask the adapter. It is the first kind of record source
// (docs/plans/linked-work.md): its issues are the work items and cases tickets link to.

import type { Db } from "../data/db.ts";
import type { Home } from "../lib/home.ts";

/** Where an issue is in its tracker's workflow, in Radar's words. `deployed`: the tracker records that its work
 *  reached the people who use it (a release, or a state the team named for it). */
export type IssueState = "open" | "started" | "review" | "done" | "deployed" | "cancelled";
/** Done, deployed and cancelled: nothing more happens to it. */
export const finished = (s: IssueState) => s === "done" || s === "deployed" || s === "cancelled";

/** A child issue as its parent sees it. */
export type Child = { key: string; state: IssueState; tracksDeploys: boolean };

/** Whether a child no longer holds its parent open: cancelled, deployed, or done in a workflow that records no
 *  deploys (where done is as far as it goes). */
export const settled = (c: Child) => c.state === "cancelled" || c.state === "deployed" || (c.state === "done" && !c.tracksDeploys);

export type Issue = {
  /** Its reference as people write it: ENG-123. */
  key: string;
  title: string;
  url: string | null;
  state: IssueState;
  /** Its description, as the tracker holds it. */
  description: string;
  /** Its latest comments, oldest first. */
  comments: { who: string; at: number; text: string }[];
  /** Whether its workflow records deploys, so `done` isn't the end. */
  tracksDeploys: boolean;
  /** Its parent's key, when it has one. */
  parent: string | null;
  children: Child[];
  /** The project it's in, its milestone and its labels, by name: left out by a tracker that has none of them. */
  project?: string | null;
  milestone?: string | null;
  labels?: string[];
};

/** Where an issue goes (src/trackers/place.ts): its team, project, a milestone of that project, and labels. `optional`
 *  labels are left off where the tracker has none by that name; a missing project or label is an error. */
export type Place = { team: string; project: string | null; milestone: string | null; labels: string[]; optional: string[] };

/** What to change of an issue already filed: the project and milestone to set (null: leave it), and labels to add. */
export type PlaceChange = { project: string | null; milestone: string | null; labels: string[]; optional: string[] };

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
  /** Files a new issue at `place`, making its milestone in the project when the project has none by that name. */
  create(c: TrackerCtx, place: Place, o: { title: string; description: string }): Promise<Issue>;
  /** Records a relation between two of its issues: `a` blocks `b`, `a` is `b`'s parent, or they're related. */
  relate(c: TrackerCtx, a: string, kind: "blocks" | "parent" | "related", b: string): Promise<void>;
  /** Takes away the relation that `a` blocks `b`, when there is one. Optional: without it a block Radar's work no longer
   *  has stays in the tracker. */
  unblock?(c: TrackerCtx, a: string, b: string): Promise<void>;
  /** Moves an issue to another project or milestone (made as `create` makes one) and adds labels, never taking one off;
   *  returns the issue as the tracker then holds it. Without it, Radar places an issue only when it files it. */
  place?(c: TrackerCtx, key: string, p: PlaceChange): Promise<Issue>;
  /** Moves an issue forward (never back: one already finished stays as it is). */
  move(c: TrackerCtx, key: string, to: Move): Promise<void>;
  /** Makes a project in the team (`team`, as `--team` names it). Only the person asks for one (radar tracker project);
   *  without it, they make projects in the tracker. */
  createProject?(c: TrackerCtx, o: { name: string; team: string; about: string | null }): Promise<{ name: string; url: string | null }>;
  /** Replaces an issue's description, and returns the issue as the tracker then holds it. Without it, Radar never
   *  rewrites a description there, and the story reaches the issue only as comments. */
  update?(c: TrackerCtx, key: string, o: { description: string }): Promise<Issue>;
  /** Adds a comment to an issue. Without it, nothing comments there. */
  comment?(c: TrackerCtx, key: string, text: string): Promise<void>;
  /** Marks `key` a duplicate of `of` and closes it. Without it, the lead is told to close it by hand. */
  duplicate?(c: TrackerCtx, key: string, of: string): Promise<void>;
  /** The PR title that names the issue as the tracker links it. Default: `ENG-123: <title>`. */
  title?: (key: string, title: string) => string;
  /** The line of a PR's body that links the issue: one that closes it on merge, or one that only names it. Default:
   *  `Closes ENG-123`, `Part of ENG-123`. */
  link?: (key: string, closes: boolean) => string;
  /** A section of an issue's description that starts collapsed. Default: an HTML `<details>` block. */
  collapsed?: (title: string, body: string) => string;
};

export class TrackerError extends Error {
  override name = "TrackerError";
}

export const titleFor = (t: Tracker, key: string, title: string): string => (t.title ? t.title(key, title) : `${key}: ${title}`);
export const linkFor = (t: Tracker, key: string, closes: boolean): string =>
  t.link ? t.link(key, closes) : `${closes ? "Closes" : "Part of"} ${key}`;
const collapsedFor = (t: Tracker, title: string, body: string): string =>
  t.collapsed ? t.collapsed(title, body) : `<details>\n<summary>${title}</summary>\n\n${body}\n\n</details>`;

/** An issue's description as Radar writes it: the ticket's story for people (its summary, sections and requirements:
 *  src/tasks/story.ts renderStory), and the worker's brief collapsed under "Agent notes". */
export function issueBody(t: Tracker, o: { story: string; notes: string | null }): string {
  const parts = [o.story.trim()];
  if (o.notes?.trim()) parts.push(collapsedFor(t, "Agent notes", o.notes.trim()));
  return parts.filter(Boolean).join("\n\n");
}
