// Fakes shared by the tests and the incident replays: Forge as the PR follower sees it, and a pull request's snapshot;
// the lead's tab as an agent's TUI, and the lead's harness process; and Herdr as Radar's launcher and pane sweep see it.
import {
  type Check,
  type Forge,
  type ForgeKind,
  type MergeBuild,
  type PollResult,
  type PrRef,
  type PrSnap,
  StillRunning,
} from "../src/forge/forge.ts";
import { GITHUB_CAPS, prKey } from "../src/forge/github/github.ts";
import { HerdrError, type HerdrIO, type PaneInfo, type TabInfo, type WorkspaceInfo } from "../src/herdr/client.ts";
import type { LeadIO } from "../src/lead/deliver.ts";
import type { LeadChild } from "../src/lead/sessions.ts";

export const snap = (number: number, o: Partial<PrSnap> = {}): PrSnap => ({
  owner: "acme",
  name: "app",
  number,
  id: `PR_${number}`,
  url: `https://github.com/acme/app/pull/${number}`,
  title: `Change ${number}`,
  author: "me",
  state: "OPEN",
  isDraft: false,
  headRef: `radar/rd-${number}`,
  headSha: "aaa111",
  headOwner: "acme",
  baseRef: "main",
  mergeable: "MERGEABLE",
  mergeState: "CLEAN",
  reviewDecision: null,
  updatedAt: "2026-11-27T10:00:00Z",
  checks: [{ name: "test", state: "pass", url: null }],
  threads: [],
  reviews: [],
  reviewRequested: [],
  ...o,
});

export class FakeGitHub implements Forge {
  readonly kind: ForgeKind = "github";
  readonly host: string = "github.com";
  readonly caps = GITHUB_CAPS;
  prs = new Map<string, PrSnap>();
  asked: PrSnap[] = [];
  calls = { poll: 0, merge: 0, details: 0, reply: 0, resolve: 0, review: 0, state: 0, build: 0 };
  /** Set: prState fails, as a network error would. */
  stateFails = false;
  posted: unknown[] = [];
  set(p: PrSnap) {
    this.prs.set(prKey(p), p);
  }
  poll(q: { repos: string[]; tracked: PrRef[] }): PollResult {
    this.calls.poll++;
    // Like the real poll: mergeability (and the merge queue) is asked separately.
    const light = (p: PrSnap) => ({
      ...p,
      mergeable: "UNKNOWN",
      mergeState: "UNKNOWN",
      queued: undefined,
      checks: [],
      threads: [],
      reviews: [],
    });
    const open = [...this.prs.values()].filter((p) => p.state === "OPEN");
    const tracked = new Map(
      q.tracked
        .map((t) => [prKey(t), this.prs.get(prKey(t))])
        .filter((x): x is [string, PrSnap] => !!x[1])
        .map(([k, v]) => [k, light(v)]),
    );
    return {
      viewer: "me",
      rate: { remaining: 4990, limit: 5000, resetAt: "2026-11-27T11:00:00Z", cost: 1 },
      ours: open.filter((p) => p.author === "me").map(light),
      reviewRequests: this.asked.map(light),
      tracked,
    };
  }
  mergeability(prs: PrRef[]) {
    this.calls.merge++;
    const all = [...this.prs.values(), ...this.asked];
    return new Map(
      prs.flatMap((r) =>
        all
          .filter((p) => prKey(p) === prKey(r))
          .map(
            (p) =>
              [
                prKey(r),
                { mergeable: p.mergeable, mergeState: p.mergeState, ...(p.queued === undefined ? {} : { queued: p.queued }) },
              ] as const,
          ),
      ),
    );
  }
  /** Full reads that fail (a gateway error) before any succeeds again. */
  failDetails = 0;
  details(prs: PrRef[]) {
    this.calls.details++;
    if (this.failDetails > 0) {
      this.failDetails--;
      throw new Error("GitHub: gh: HTTP 502");
    }
    // Like GitHub's full read: no mergeability (it's asked separately, with `mergeability`).
    return prs
      .map((r) => this.prs.get(prKey(r)) ?? this.asked.find((a) => prKey(a) === prKey(r)))
      .filter((x): x is PrSnap => !!x)
      .map((p) => ({ ...p, mergeable: "UNKNOWN", mergeState: "UNKNOWN", queued: undefined }));
  }
  prState(r: PrRef) {
    this.calls.state++;
    if (this.stateFails) throw new Error("connect ETIMEDOUT");
    return this.prs.get(prKey(r))?.state ?? this.asked.find((a) => prKey(a) === prKey(r))?.state ?? null;
  }
  /** The base build of each merged PR's merge commit, by prKey. Unset: a merged PR's build is green. */
  builds = new Map<string, MergeBuild | null>();
  mergeBuild(r: PrRef): MergeBuild | null {
    this.calls.build++;
    if (this.prs.get(prKey(r))?.state !== "MERGED") return null;
    return this.builds.has(prKey(r))
      ? (this.builds.get(prKey(r)) ?? null)
      : { sha: `merge${r.number}`, checks: [{ name: "test", state: "pass", url: null }] };
  }
  reply(_id?: string, _body?: string) {
    this.calls.reply++;
  }
  resolve() {
    this.calls.resolve++;
  }
  comments: { id: string; body: string }[] = [];
  comment(id: string, body: string) {
    this.comments.push({ id, body });
  }
  /** Reviews re-requested, in order; GitHub lists the reviewer as requested from then on, until they review. */
  requested: { pr: string; logins: string[] }[] = [];
  requestReview(pr: PrRef, logins: string[]) {
    this.requested.push({ pr: prKey(pr), logins });
    const p = this.prs.get(prKey(pr));
    if (p) p.reviewRequested = [...new Set([...p.reviewRequested, ...logins])];
  }
  review(_: string, r: unknown) {
    this.calls.review++;
    this.posted.push(r);
    return "https://github.com/acme/app/pull/9#review-1";
  }
  reran: string[][] = [];
  /** The failed runs on each commit that `beyondSha` reruns find (a failure past the checks the read lists). */
  failedRuns = new Map<string, string[]>();
  /** Runs whose other jobs are still going: GitHub won't re-run their failed ones yet. */
  stillGoing = new Set<string>();
  rerunFailed(_pr: PrRef, failed: Check[], beyondSha?: string) {
    const waiting = failed.filter((f) => this.stillGoing.has(/runs\/(\d+)/.exec(f.url ?? "")?.[1] ?? ""));
    if (waiting.length) throw new StillRunning("the run is still going", [], waiting);
    const runs = failed.map((f) => /runs\/(\d+)/.exec(f.url ?? "")?.[1]).filter((x): x is string => !!x);
    for (const id of beyondSha ? (this.failedRuns.get(beyondSha) ?? []) : []) if (!runs.includes(id)) runs.push(id);
    this.reran.push(runs);
    return runs;
  }
  labelled: { pr: string; add: string[]; remove: string[] }[] = [];
  label(pr: PrRef, o: { add: string[]; remove: string[] }) {
    this.labelled.push({ pr: prKey(pr), ...o });
  }
  created: unknown[] = [];
  closed: string[] = [];
  repoForPr(_o: string, _n: string, head: string) {
    const open = [...this.prs.values()].find((p) => p.headRef === head && p.state === "OPEN");
    return { id: "R_1", defaultBranch: "main", open: open ? { number: open.number, url: open.url } : null };
  }
  openPr(o: { head: string; title: string; base: string; draft: boolean }) {
    this.created.push(o);
    const n = 41 + this.created.length;
    return { id: `PR_new${n}`, number: n, url: `https://github.com/acme/app/pull/${n}` };
  }
  closePr(id: string) {
    this.closed.push(id);
    for (const p of this.prs.values()) if (p.id === id) p.state = "CLOSED";
  }
  readyPr() {}
  editPr() {}
  /** What attach hosted, by name; each is linked as if on github.com. */
  attached = new Map<string, Buffer>();
  attach(repo: { owner: string; name: string }, file: { name: string; bytes: Buffer }): string {
    this.attached.set(file.name, file.bytes);
    return `https://github.com/${repo.owner}/${repo.name}/blob/c0ffee/${file.name}?raw=true`;
  }
}

/** The lead's tab, faked as an agent's TUI: its state, what's above the input box, and the box. A line goes in when
 *  Enter reaches a box with something in it; `swallow` loses the next Enters, the way a burst taken as a paste loses
 *  its Enter. `workOnSubmit`: the agent goes to working when a line goes in. No test reaches a real terminal. */
export class FakeLeadTab implements LeadIO {
  status: string | null = "idle";
  history: string[] = ["Radar"];
  box = "";
  /** The real text behind a paste's placeholder in the box. */
  private pasted: string | null = null;
  swallow = 0;
  workOnSubmit = false;
  /** The agent behind the tab, given each line that went in (the simulator answers through Radar's hook). */
  onSubmit: ((text: string) => void) | null = null;
  /** Every line that went in, in order. */
  sent: string[] = [];
  /** Everything Radar typed (send-text and run), whether or not it went in. */
  typed: string[] = [];
  enters = 0;
  /** Claude Code's prompt suggestion: drawn dim (SGR 2) in an empty box; typing replaces it, and Enter on an empty box
   *  sends it as if the person had typed it. */
  suggestion: string | null = null;
  /** The suggestion shown after each of the agent's turns. */
  suggestAfterTurn: string | null = null;
  /** Calls into the tab that are lost whole: neither their text nor their Enter arrive. */
  drop = 0;
  async leadPane() {
    return this.status === null ? null : { id: "p-lead", agentStatus: this.status };
  }
  async screen(_?: string) {
    const input = this.box || (this.suggestion ? `\x1b[2m${this.suggestion}\x1b[0m` : "");
    return [
      ...this.history.slice(-12),
      "────────────────",
      `\x1b[38;2;153;153;153m>\x1b[0m ${input}`,
      "────────────────",
      "  ? for shortcuts",
    ].join("\n");
  }
  async type(_: string, text: string) {
    this.typed.push(text);
    if (this.drop > 0) {
      this.drop--;
      return;
    }
    this.suggestion = null;
    if (text.includes("\n")) {
      this.pasted = text;
      this.box += `[Pasted text #1 +${text.split("\n").length} lines]`;
    } else this.box += text;
  }
  async keys(_: string, keys: string[]) {
    for (const k of keys) if (k === "enter") this.enter();
  }
  async run(_: string, line: string) {
    this.typed.push(line);
    if (this.drop > 0) {
      this.drop--;
      return;
    }
    this.suggestion = null;
    this.box += line;
    this.enter();
  }
  private enter() {
    this.enters++;
    if (this.swallow > 0) {
      this.swallow--;
      return;
    }
    if (!this.box && this.suggestion) this.box = this.suggestion;
    this.suggestion = null;
    if (!this.box) return;
    const text = this.pasted ?? this.box;
    this.sent.push(text);
    this.history.push(`> ${text.split("\n")[0]}`);
    this.box = "";
    this.pasted = null;
    if (this.workOnSubmit) this.status = "working";
    this.onSubmit?.(text);
  }
  /** The person types into the box (the screen changes with each keystroke). */
  personTypes(s: string) {
    this.box = s;
    this.pasted = null;
    this.suggestion = null;
  }
  /** The agent answers and its turn ends. */
  answer(text: string) {
    this.history.push(`● ${text}`);
    this.status = "idle";
    this.suggestion = this.suggestAfterTurn;
  }
}

/** The lead's harness process, faked: `argv` is what Radar would have run; kill() ends it, as the person quitting
 *  does (`exit`). */
export class FakeLeadChild implements LeadChild {
  readonly argv: string[];
  killed = false;
  private done: (n: number) => void = () => {};
  readonly exited: Promise<number>;
  constructor(argv: string[]) {
    this.argv = argv;
    this.exited = new Promise((r) => {
      this.done = r;
    });
  }
  kill() {
    this.killed = true;
    this.done(143);
  }
  exit(code = 0) {
    this.done(code);
  }
  /** The value after a flag in its command line. */
  flag(f: string): string | undefined {
    const i = this.argv.indexOf(f);
    return i >= 0 ? this.argv[i + 1] : undefined;
  }
}

type FakePane = PaneInfo & { command: string | null };

/** Herdr in memory: workspaces, tabs and panes, with ids that start over when it restarts (as Herdr's can). Radar's
 *  launcher and pane sweep drive it through the same calls they make on the real socket. `failRun`, `failClose`: the
 *  next calls of that kind fail with this message (a pane whose shell never came up, a close Herdr didn't answer). */
export class FakeHerdr implements HerdrIO {
  private spaces: WorkspaceInfo[] = [];
  private tabList: TabInfo[] = [];
  readonly panesById = new Map<string, FakePane>();
  private seq = 0;
  failRun: string | null = null;
  failClose: string | null = null;
  /** Pane ids closed through closePane, in order. */
  readonly closed: string[] = [];
  private nextId(kind: string) {
    return `${kind}-${++this.seq}`;
  }

  async workspaces(): Promise<WorkspaceInfo[]> {
    return this.spaces.map((w) => ({ ...w, tab_count: this.tabList.filter((t) => t.workspace_id === w.workspace_id).length }));
  }
  async ensureWorkspace(label: string, _cwd: string): Promise<{ workspace: WorkspaceInfo; created: boolean; rootPane?: PaneInfo }> {
    const found = this.spaces.find((w) => w.label === label);
    if (found) return { workspace: found, created: false };
    const workspace = { workspace_id: this.nextId("w"), label, active_tab_id: "", tab_count: 0 };
    this.spaces.push(workspace);
    return { workspace, created: true };
  }
  async tabs(workspaceId: string): Promise<TabInfo[]> {
    return this.tabList
      .filter((t) => t.workspace_id === workspaceId)
      .map((t) => ({ ...t, pane_count: [...this.panesById.values()].filter((p) => p.tab_id === t.tab_id).length }));
  }
  async createTab(workspaceId: string, label: string, cwd: string): Promise<{ tab: TabInfo; pane: PaneInfo }> {
    const tab = { tab_id: this.nextId("t"), workspace_id: workspaceId, label, pane_count: 1 };
    this.tabList.push(tab);
    const pane = this.add(workspaceId, tab.tab_id, cwd);
    return { tab, pane: { ...pane } };
  }
  async panes(workspaceId: string): Promise<PaneInfo[]> {
    return [...this.panesById.values()].filter((p) => p.workspace_id === workspaceId).map((p) => ({ ...p }));
  }
  async layout(paneId: string): Promise<{ panes: { pane_id: string; rect: { width: number; height: number } }[] }> {
    const tab = this.get(paneId).tab_id;
    return {
      panes: [...this.panesById.values()]
        .filter((p) => p.tab_id === tab)
        .map((p) => ({ pane_id: p.pane_id, rect: { width: 120, height: 40 } })),
    };
  }
  async splitPane(target: string, _direction: "right" | "down", cwd: string): Promise<PaneInfo> {
    const t = this.get(target);
    return { ...this.add(t.workspace_id, t.tab_id, cwd) };
  }
  async renamePane(paneId: string, label: string): Promise<void> {
    this.get(paneId).label = label;
  }
  async runInPane(paneId: string, command: string): Promise<void> {
    const p = this.get(paneId);
    if (this.failRun) throw new HerdrError(`pane run ${paneId}: ${this.failRun}`);
    p.command = command;
  }
  async closePane(paneId: string): Promise<void> {
    if (this.failClose) throw new HerdrError(`pane.close: ${this.failClose}`);
    const p = this.get(paneId);
    this.panesById.delete(paneId);
    this.closed.push(paneId);
    if (![...this.panesById.values()].some((x) => x.tab_id === p.tab_id)) this.tabList = this.tabList.filter((t) => t.tab_id !== p.tab_id);
  }
  async closeTab(tabId: string): Promise<void> {
    for (const p of [...this.panesById.values()].filter((x) => x.tab_id === tabId)) this.panesById.delete(p.pane_id);
    this.tabList = this.tabList.filter((t) => t.tab_id !== tabId);
  }

  /** The person opens a tab of their own in the workspace, with one pane labelled `label`. */
  personOpens(workspace: string, tabLabel: string, label: string): PaneInfo {
    const ws = this.spaces.find((w) => w.label === workspace);
    if (!ws) throw new Error(`fake herdr: no workspace ${workspace}`);
    const tab = { tab_id: this.nextId("t"), workspace_id: ws.workspace_id, label: tabLabel, pane_count: 1 };
    this.tabList.push(tab);
    const p = this.add(ws.workspace_id, tab.tab_id, "/home/someone");
    p.label = label;
    return { ...p };
  }
  /** Herdr restarts: every pane and tab is gone, and ids start over. The workspace comes back with the same label (and,
   *  `sameIds`, the same id). */
  restart(o: { sameIds?: boolean } = {}): void {
    this.panesById.clear();
    this.tabList = [];
    const labels = this.spaces.map((w) => w.label);
    const ids = this.spaces.map((w) => w.workspace_id);
    if (o.sameIds) this.seq = 0;
    this.spaces = labels.map((label, i) => ({
      workspace_id: o.sameIds ? (ids[i] as string) : this.nextId("w"),
      label,
      active_tab_id: "",
      tab_count: 0,
    }));
    if (o.sameIds) this.seq = Math.max(0, ...ids.map((id) => Number(id.split("-")[1]) || 0));
  }
  isOpen(paneId: string): boolean {
    return this.panesById.has(paneId);
  }

  private add(workspaceId: string, tabId: string, cwd: string): FakePane {
    const p: FakePane = { pane_id: this.nextId("p"), tab_id: tabId, workspace_id: workspaceId, cwd, label: null, command: null };
    this.panesById.set(p.pane_id, p);
    return p;
  }
  private get(paneId: string): FakePane {
    const p = this.panesById.get(paneId);
    if (!p) throw new HerdrError(`pane ${paneId}: not_found: no such pane`);
    return p;
  }
}
