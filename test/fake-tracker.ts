// A tracker in memory for tests and replays (src/trackers/tracker.ts): issues by key, each with a state, a parent,
// comments, a project, milestone and labels; what Radar filed, related, moved, placed, commented and marked duplicate.
// With `strict`, only the projects in `projects` (each with its milestones) and the labels in `labels` exist; without
// it, any does. `hold()` keeps the next create waiting
// until released, to run something else while a filer waits on the tracker.

import { type Issue, type IssueState, type Place, type PlaceChange, type Tracker, TrackerError } from "../src/trackers/tracker.ts";

type Stored = {
  title: string;
  state: IssueState;
  parent: string | null;
  description: string;
  comments: string[];
  project: string | null;
  milestone: string | null;
  labels: string[];
};

export class FakeTracker implements Tracker {
  name = "fake";
  label = "Fake";
  team = "a team's key (ENG)";
  issues = new Map<string, Stored>();
  created: ({ title: string; description: string } & Place)[] = [];
  related: string[] = [];
  unblocked: string[] = [];
  moved: string[] = [];
  commented: string[] = [];
  updated: string[] = [];
  duplicates: string[] = [];
  placed: string[] = [];
  projects = new Map<string, string[]>();
  labels = new Set<string>();
  madeProjects: string[] = [];
  strict = false;
  /** Whether a workflow's teams record deploys, so done isn't the end. */
  deploys = false;
  /** Calls that fail before the next one goes through. */
  down = 0;
  next = 200;
  private held: (() => void) | null = null;
  private waiting: Promise<void> | null = null;
  add(
    key: string,
    o: {
      title?: string;
      state?: IssueState;
      parent?: string | null;
      description?: string;
      project?: string | null;
      milestone?: string | null;
      labels?: string[];
    } = {},
  ) {
    this.issues.set(key, {
      title: o.title ?? `Issue ${key}`,
      state: o.state ?? "open",
      parent: o.parent ?? null,
      description: o.description ?? "",
      comments: [],
      project: o.project ?? null,
      milestone: o.milestone ?? null,
      labels: o.labels ?? [],
    });
  }
  /** The labels there are of `wanted`: all of `labels` (an error otherwise), and those of `optional`. */
  private usable(labels: string[], optional: string[]): string[] {
    if (!this.strict) return [...labels, ...optional];
    const missing = labels.filter((l) => !this.labels.has(l));
    if (missing.length) throw new TrackerError(`no label ${missing.join(", ")}`);
    return [...labels, ...optional.filter((l) => this.labels.has(l))];
  }
  /** The milestone in the project, made when it isn't there. */
  private milestoneIn(project: string, milestone: string | null): string | null {
    if (!this.strict && !this.projects.has(project)) this.projects.set(project, []);
    const ms = this.projects.get(project);
    if (!ms) throw new TrackerError(`no project named ${project}`);
    if (milestone && !ms.includes(milestone)) ms.push(milestone);
    return milestone;
  }
  /** Holds the next create until the returned function is called. */
  hold(): () => void {
    this.waiting = new Promise((r) => {
      this.held = r;
    });
    return () => this.held?.();
  }
  private call() {
    if (this.down > 0) {
      this.down--;
      throw new TrackerError("the tracker is down");
    }
  }
  parse(ref: string) {
    const m = /^([A-Za-z]+-\d+)$/.exec(ref.trim()) ?? /\/issue\/([A-Za-z]+-\d+)/.exec(ref);
    return m ? (m[1] as string).toUpperCase() : null;
  }
  async lookup(_c: unknown, key: string): Promise<Issue> {
    this.call();
    const i = this.issues.get(key);
    if (!i) throw new TrackerError(`no issue ${key}`);
    const children = [...this.issues].filter(([, x]) => x.parent === key);
    return {
      key,
      title: i.title,
      url: `https://tracker.example/issue/${key}`,
      state: i.state,
      description: i.description,
      comments: i.comments.map((text, n) => ({ who: "Sam", at: Date.parse("2026-12-10T09:00:00Z") + n, text })),
      tracksDeploys: this.deploys,
      parent: i.parent,
      children: children.map(([k, x]) => ({ key: k, state: x.state, tracksDeploys: this.deploys })),
      project: i.project,
      milestone: i.milestone,
      labels: [...i.labels],
    };
  }
  async create(_c: unknown, place: Place, o: { title: string; description: string }) {
    this.call();
    const wait = this.waiting;
    this.waiting = null;
    if (wait) await wait;
    const labels = this.usable(place.labels, place.optional);
    const milestone = place.project ? this.milestoneIn(place.project, place.milestone) : null;
    this.created.push({ ...place, ...o });
    const key = `${place.team}-${this.next++}`;
    this.add(key, { title: o.title, description: o.description, project: place.project, milestone, labels });
    return this.lookup(null, key);
  }
  async place(_c: unknown, key: string, p: PlaceChange) {
    this.call();
    const i = this.issues.get(key);
    if (!i) throw new TrackerError(`no issue ${key}`);
    const labels = this.usable(p.labels, p.optional);
    if (p.project) {
      i.milestone = this.milestoneIn(p.project, p.milestone);
      i.project = p.project;
    } else if (p.milestone) {
      if (!i.project) throw new TrackerError(`${key} is in no project`);
      i.milestone = this.milestoneIn(i.project, p.milestone);
    }
    i.labels = [...new Set([...i.labels, ...labels])];
    this.placed.push(`${key} ${[p.project, p.milestone, ...labels].filter(Boolean).join(" / ")}`);
    return this.lookup(null, key);
  }
  async createProject(_c: unknown, o: { name: string; team: string; about: string | null }) {
    this.call();
    this.projects.set(o.name, []);
    this.madeProjects.push(`${o.name} in ${o.team}`);
    return { name: o.name, url: null };
  }
  async relate(_c: unknown, a: string, kind: "blocks" | "parent" | "related", b: string) {
    this.call();
    this.related.push(`${a} ${kind} ${b}`);
    if (kind === "parent") (this.issues.get(b) as Stored).parent = a;
  }
  async unblock(_c: unknown, a: string, b: string) {
    this.call();
    this.related = this.related.filter((r) => r !== `${a} blocks ${b}`);
    this.unblocked.push(`${a} blocks ${b}`);
  }
  async move(_c: unknown, key: string, to: "review" | "done") {
    this.call();
    const i = this.issues.get(key);
    if (!i) throw new TrackerError(`no issue ${key}`);
    if (i.state === "done" || i.state === "deployed" || i.state === "cancelled") return;
    this.moved.push(`${key} ${to}`);
    i.state = to;
  }
  async update(_c: unknown, key: string, o: { description: string }) {
    this.call();
    const i = this.issues.get(key);
    if (!i) throw new TrackerError(`no issue ${key}`);
    i.description = o.description;
    this.updated.push(key);
    return this.lookup(null, key);
  }
  async comment(_c: unknown, key: string, text: string) {
    this.call();
    const i = this.issues.get(key);
    if (!i) throw new TrackerError(`no issue ${key}`);
    i.comments.push(text);
    this.commented.push(`${key}: ${text}`);
  }
  async duplicate(_c: unknown, key: string, of: string) {
    this.call();
    const i = this.issues.get(key);
    if (!i) throw new TrackerError(`no issue ${key}`);
    i.state = "cancelled";
    this.duplicates.push(`${key} of ${of}`);
  }
}
