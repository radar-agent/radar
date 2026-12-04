// The production Launcher. Workers (and Radar's own jobs) share a "workers" tab, each in a pane of its own labelled
// with what it's doing: the tab splits its largest pane for each new one, so they tile into a grid, and a pane closes
// when its worker is done (a tab closes with its last pane). Past PER_TAB panes a second tab ("workers 2") opens,
// so no pane gets too small to read. Anything launched without a group gets a tab of its own, as before.
//
// Every pane is recorded (src/herdr/panes.ts) as soon as Herdr has made it, before its label or its command: a pane
// whose command never started is still Radar's to close. `sweep` closes the recorded panes whose owner has ended.
import type { Launched, Launcher, LaunchSpec, SweepOpts } from "../conductor/conductor.ts";
import type { Db } from "../data/db.ts";
import { nowMs } from "../lib/time.ts";
import { HerdrError, type HerdrIO, type PaneInfo } from "./client.ts";
import { forgetLabel, recordPane, type SweepReport, sweepPanes } from "./panes.ts";

export const PER_TAB = 6;
const groupTab = (group: string, n: number) => (n === 1 ? group : `${group} ${n}`);
export const isGroupTab = (label: string, group = "workers") => label === group || new RegExp(`^${group} \\d+$`).test(label);

export class HerdrLauncher implements Launcher {
  private readonly herdr: HerdrIO;
  private readonly workspace: string;
  private readonly home: string;
  private readonly db: Db;
  constructor(herdr: HerdrIO, workspace: string, home: string, db: Db) {
    this.herdr = herdr;
    this.workspace = workspace;
    this.home = home;
    this.db = db;
  }

  /** Records the pane Herdr just made, gives it its label, then runs the command in it. */
  private async begin(s: LaunchSpec, ws: string, tabId: string, pane: PaneInfo, label: string | null): Promise<Launched> {
    const record = recordPane(this.db, { pane, workspaceId: ws, tabId, label, owner: s.owner, now: nowMs() });
    if (label) await this.herdr.renamePane(pane.pane_id, label).catch(() => forgetLabel(this.db, record));
    await this.herdr.runInPane(pane.pane_id, s.command);
    return { tabId, paneId: pane.pane_id };
  }

  async start(s: LaunchSpec): Promise<Launched> {
    const { workspace } = await this.herdr.ensureWorkspace(this.workspace, this.home);
    const ws = workspace.workspace_id;
    if (!s.group) {
      const { tab, pane } = await this.herdr.createTab(ws, s.label, s.cwd, s.env);
      return this.begin(s, ws, tab.tab_id, pane, s.title ?? null);
    }
    const tabs = (await this.herdr.tabs(ws)).filter((t) => isGroupTab(t.label, s.group));
    const room = tabs.find((t) => t.pane_count < PER_TAB);
    let pane: PaneInfo;
    let tabId: string;
    if (room) {
      // Split the biggest pane in the tab: wide ones side by side, tall ones top and bottom (cells are about twice
      // as tall as they are wide), which keeps the panes close to a grid as they come and go.
      const first = (await this.herdr.panes(ws)).find((p) => p.tab_id === room.tab_id);
      if (!first) throw new HerdrError(`tab ${room.label} has no panes`);
      const panes = (await this.herdr.layout(first.pane_id)).panes;
      const big = panes.reduce((a, b) => (b.rect.width * b.rect.height > a.rect.width * a.rect.height ? b : a));
      pane = await this.herdr.splitPane(big.pane_id, big.rect.width >= big.rect.height * 2.2 ? "right" : "down", s.cwd, s.env);
      tabId = room.tab_id;
    } else {
      const used = new Set(tabs.map((t) => t.label));
      let n = 1;
      while (used.has(groupTab(s.group, n))) n++;
      const created = await this.herdr.createTab(ws, groupTab(s.group, n), s.cwd, s.env);
      pane = created.pane;
      tabId = created.tab.tab_id;
    }
    return this.begin(s, ws, tabId, pane, s.title ?? s.label);
  }

  async close(w: Launched): Promise<void> {
    if (w.paneId) await this.herdr.closePane(w.paneId);
    else if (w.tabId) await this.herdr.closeTab(w.tabId);
  }

  sweep(o: SweepOpts): Promise<SweepReport> {
    return sweepPanes(this.db, this.herdr, { ...o, workspace: this.workspace });
  }
}
