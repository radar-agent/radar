// A tracker in memory for tests and replays (src/trackers/tracker.ts): issues by key, each with a state, a parent and
// comments; what Radar filed, related, moved, commented and marked duplicate. `hold()` keeps the next create waiting
// until released, to run something else while a filer waits on the tracker.

import { type Issue, type IssueState, type Place, type Tracker, TrackerError } from "../src/trackers/tracker.ts";

type Stored = { title: string; state: IssueState; parent: string | null; description: string; comments: string[] };

export class FakeTracker implements Tracker {
  name = "fake";
  label = "Fake";
  team = "a team's key (ENG)";
  issues = new Map<string, Stored>();
  created: ({ title: string; description: string } & Place)[] = [];
  related: string[] = [];
  moved: string[] = [];
  commented: string[] = [];
  duplicates: string[] = [];
  /** Whether a workflow's teams record deploys, so done isn't the end. */
  deploys = false;
  /** Calls that fail before the next one goes through. */
  down = 0;
  next = 200;
  private held: (() => void) | null = null;
  private waiting: Promise<void> | null = null;
  add(key: string, o: { title?: string; state?: IssueState; parent?: string | null; description?: string } = {}) {
    this.issues.set(key, {
      title: o.title ?? `Issue ${key}`,
      state: o.state ?? "open",
      parent: o.parent ?? null,
      description: o.description ?? "",
      comments: [],
    });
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
    };
  }
  async create(_c: unknown, place: Place, o: { title: string; description: string }) {
    this.call();
    const wait = this.waiting;
    this.waiting = null;
    if (wait) await wait;
    this.created.push({ ...place, ...o });
    const key = `${place.team}-${this.next++}`;
    this.add(key, { title: o.title, description: o.description });
    return this.lookup(null, key);
  }
  async relate(_c: unknown, a: string, kind: "blocks" | "parent", b: string) {
    this.call();
    this.related.push(`${a} ${kind} ${b}`);
    if (kind === "parent") (this.issues.get(b) as Stored).parent = a;
  }
  async move(_c: unknown, key: string, to: "review" | "done") {
    this.call();
    const i = this.issues.get(key);
    if (!i) throw new TrackerError(`no issue ${key}`);
    if (i.state === "done" || i.state === "deployed" || i.state === "cancelled") return;
    this.moved.push(`${key} ${to}`);
    i.state = to;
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
