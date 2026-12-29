// `radar` with no arguments: bring up Radar's Herdr workspace (a `radar` tab to talk with it, a `conductor` tab and a
// `logs` tab, each a plain foreground process), then attach to Herdr. `radar stop` closes the workspace and nothing of
// Radar is left running.

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../data/db.ts";
import { inProgressClaims } from "../data/queries/conductor.ts";
import * as workerRows from "../data/tables/workers.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { point } from "../lib/modules.ts";
import { restartLoop } from "../lib/restart.ts";
import { nowMs } from "../lib/time.ts";
import { releaseSlot } from "../pool/pool.ts";
import { endWorker } from "../tasks/finish.ts";
import { release } from "../tasks/tickets.ts";
import { Herdr, herdrBin, herdrRunning } from "./client.ts";
import { isGroupTab } from "./launcher.ts";
import { markTabsClosed } from "./panes.ts";

/** Labels of the tabs modules' conductor jobs open (the ingest tab), so they count as Radar's own. */
export const JOB_TABS = point<string>("job-tabs");

export type SessionOpts = { home: Home; cfg: Config; log: Logger; radarCmd: string; env: Record<string, string> };

/** The tabs Radar keeps in its workspace, and what each runs. The conductor, the web UI's server and the hub start again
 *  when they stop for new code, crash or are killed (restartLoop, src/lib/restart.ts). `hub`: worker machines are set up (src/node/), so the
 *  hub they reach runs too. */
export const SESSION_TABS = (radar: string, o: { hub?: boolean } = {}) => [
  { label: "radar", command: `${radar} lead` },
  { label: "inbox", command: `${radar} inbox --pane` },
  { label: "conductor", command: restartLoop(`${radar} conductor`) },
  { label: "ui", command: restartLoop(`${radar} ui --open`, `${radar} ui`) },
  ...(o.hub ? [{ label: "hub", command: restartLoop(`${radar} hub`) }] : []),
  { label: "logs", command: `${radar} logs --follow` },
];

/** Worker machines are set up once the hub has its certificate (`radar machine add` makes it). */
const hubInUse = (home: Home) => existsSync(join(home.root, "hub", "cert.pem"));

async function waitForServer(ms: number): Promise<boolean> {
  const end = nowMs() + ms;
  while (nowMs() < end) {
    if (herdrRunning()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return herdrRunning();
}

/** Ensures the workspace and its tabs exist (idempotent: running `radar` twice doesn't duplicate anything). */
export async function setupWorkspace(o: SessionOpts, herdr = new Herdr()): Promise<string> {
  const { workspace, created, rootPane } = await herdr.ensureWorkspace(o.cfg.workspace, o.home.root, o.env);
  const tabs = await herdr.tabs(workspace.workspace_id);
  for (const [i, t] of SESSION_TABS(o.radarCmd, { hub: hubInUse(o.home) }).entries()) {
    if (tabs.some((x) => x.label === t.label)) continue;
    // A new workspace comes with one tab: use it for the first of ours.
    if (created && i === 0 && rootPane) {
      await herdr.renameTab(rootPane.tab_id, t.label);
      await herdr.runInPane(rootPane.pane_id, t.command);
    } else {
      const { pane } = await herdr.createTab(workspace.workspace_id, t.label, o.home.root, o.env);
      await herdr.runInPane(pane.pane_id, t.command);
    }
    o.log.info("session.tab", `opened the ${t.label} tab`);
  }
  return workspace.workspace_id;
}

export async function startSession(o: SessionOpts): Promise<number> {
  const inside = process.env.HERDR_ENV === "1";
  if (!herdrRunning()) {
    if (spawnSync(herdrBin(), ["--version"], { stdio: "ignore" }).status !== 0) {
      o.log.error("session.no_herdr", "herdr isn't installed. Install it from https://herdr.dev, then run radar again.");
      return 1;
    }
    o.log.info("session.server", "starting the herdr server");
    spawn(herdrBin(), ["server"], { detached: true, stdio: "ignore" }).unref();
    if (!(await waitForServer(10_000))) {
      o.log.error("session.server", "the herdr server didn't come up; run `herdr` once yourself, then `radar`");
      return 1;
    }
  }
  const herdr = new Herdr();
  const ws = await setupWorkspace(o, herdr);
  if (inside) {
    await herdr.focusWorkspace(ws);
    o.log.info("session.ready", `Radar is up in the "${o.cfg.workspace}" workspace`);
    return 0;
  }
  // Outside Herdr: attach this terminal to it.
  return spawnSync(herdrBin(), [], { stdio: "inherit" }).status ?? 0;
}

/** The Herdr tab this process runs in, if any. */
function currentTab(): string | null {
  const cur = spawnSync(herdrBin(), ["pane", "current"], { encoding: "utf8", timeout: 5_000 }).stdout ?? "";
  return /"tab_id"\s*:\s*"([^"]+)"/.exec(cur)?.[1] ?? null;
}

/** `radar stop`: stops what Radar started and nothing else. Closes the conductor first (so nothing new starts), then
 * the workers' tabs, then puts their work away (uncommitted work becomes a WIP commit on its branch, the checkout goes
 * back to the pool, the ticket back to todo without counting a failed attempt), then Radar's own tabs. Tabs you opened
 * yourself in the workspace, and the workspace, stay. `server` also stops Herdr, which ends every workspace. */
export async function stopSession(
  o: {
    db: Db;
    home: Home;
    cfg: Config;
    log: Logger;
    server: boolean;
    radarCmd?: string;
    say: (m: string) => void;
    currentTab?: () => string | null;
  },
  herdr = new Herdr(),
): Promise<string[]> {
  const said: string[] = [];
  const say = (m: string) => {
    said.push(m);
    o.log.info("session.stop", m);
    return o.say(m);
  };
  const pc = { db: o.db, home: o.home, log: o.log, actor: "human:stop", budget: o.cfg.budget };
  const policy = { maxAttempts: o.cfg.maxAttempts, retryBaseMs: o.cfg.retryBaseMs };

  // Which tabs are Radar's: its fixed tabs by label, scheduled jobs by name, workers by the tab id recorded at start.
  const own = new Set([
    ...SESSION_TABS(o.radarCmd ?? "radar", { hub: true }).map((t) => t.label),
    ...o.cfg.schedule.map((j) => j.job),
    ...JOB_TABS.list(),
  ]);
  const workerTabs = new Set(workerRows.openTabIds(o.db));
  let tabs: { tab_id: string; label: string }[] = [];
  let mine: string | null = null;
  let wsId: string | null = null;
  if (herdrRunning()) {
    const ws = (await herdr.workspaces()).find((w) => w.label === o.cfg.workspace);
    if (ws) tabs = await herdr.tabs(ws.workspace_id);
    wsId = ws?.workspace_id ?? null;
    mine = (o.currentTab ?? currentTab)();
  }
  // The tabs Herdr confirmed closed: the panes Radar recorded in them are marked closed, and no others.
  const closed: string[] = [];
  const close = async (t: { tab_id: string; label: string }) => {
    if (t.tab_id === mine) return;
    await herdr
      .closeTab(t.tab_id)
      .then(() => closed.push(t.tab_id))
      .catch((e) => o.log.debug("session.stop", `tab ${t.label} didn't close: ${(e as Error).message}`));
  };

  const conductor = tabs.find((t) => t.label === "conductor");
  if (conductor) {
    say("stopping the conductor");
    await close(conductor);
  }
  const workers = tabs.filter((t) => workerTabs.has(t.tab_id));
  if (workers.length) say(`stopping ${workers.length} worker(s): ${workers.map((t) => t.label).join(", ")}`);
  for (const t of workers) await close(t);

  // Every run ends with its claim (src/invariants/invariants.ts, released-run-ends), so its pane is the sweep's to close if
  // its tab didn't.
  const busy = inProgressClaims(o.db);
  for (const t of busy) {
    const { wip } = releaseSlot(pc, t.id);
    release(o.db, "human:stop", t.id, t.claim_epoch, { to: "todo" }, policy, nowMs());
    endWorker(o.db, t.id, t.claim_epoch, "stopped");
    say(`${t.id}: back to todo${wip ? `, uncommitted work saved as ${wip}` : ""}`);
  }

  const isOwn = (label: string) => own.has(label) || isGroupTab(label);
  const rest = tabs.filter((t) => isOwn(t.label) && t !== conductor && !workers.includes(t));
  if (rest.length) say(`closing ${rest.map((t) => t.label).join(", ")}`);
  const others = tabs.filter((t) => !isOwn(t.label) && !workerTabs.has(t.tab_id));
  if (others.length) say(`leaving ${others.length} tab(s) Radar didn't open`);
  if (o.server) say("stopping the herdr server (every workspace closes, including tabs Radar didn't open)");
  for (const t of rest) await close(t);
  const now = nowMs();
  markTabsClosed(o.db, wsId, closed, "stop", now);
  workerRows.patchWhere(o.db, { tab_closed: 0, tab_id: closed }, { tab_closed: 1 });
  const self = tabs.find((t) => t.tab_id === mine && (isOwn(t.label) || workerTabs.has(t.tab_id)));
  if (o.server) {
    // Stopping Herdr ends every pane in it: Radar's are closed, recorded or not.
    if (spawnSync(herdrBin(), ["server", "stop"], { stdio: "ignore" }).status === 0) {
      markTabsClosed(o.db, null, [], "server", now);
      workerRows.patchWhere(o.db, { tab_closed: 0 }, { tab_closed: 1 });
    }
  } else if (self) await herdr.closeTab(self.tab_id).catch(() => {}); // last: this ends the process running `radar stop`
  return said;
}
