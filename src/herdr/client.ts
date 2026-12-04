// A small client for Herdr, the terminal multiplexer every Radar process runs in. Requests go over Herdr's socket as
// newline-delimited JSON ({id, method, params} -> {id, result} | {id, error}). Tabs are created over the socket, so a
// worker's environment never appears in any process's argv. Commands are started with `herdr pane run`, which queues
// the text and Enter together.
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { run } from "../lib/run.ts";

export class HerdrError extends Error {
  override name = "HerdrError";
}

/** A pane as Herdr reports it. `terminal_id`: the terminal behind it, when Herdr reports one (Radar records it, so a pane id
 *  Herdr hands out again after a restart isn't taken for the pane Radar opened). */
export type PaneInfo = {
  pane_id: string;
  tab_id: string;
  workspace_id: string;
  cwd?: string;
  label?: string | null;
  terminal_id?: string | null;
};
export type TabInfo = { tab_id: string; workspace_id: string; label: string; pane_count: number };
export type WorkspaceInfo = { workspace_id: string; label: string; active_tab_id: string; tab_count: number };

export function socketPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.HERDR_SOCKET_PATH || join(homedir(), ".config", "herdr", "herdr.sock");
}

export const herdrRunning = (env: NodeJS.ProcessEnv = process.env) => existsSync(socketPath(env));

/** The herdr CLI (HERDR_BIN_PATH, else `herdr` on PATH). */
export const herdrBin = (env: NodeJS.ProcessEnv = process.env) => env.HERDR_BIN_PATH || "herdr";

let seq = 0;

/** What Radar's launcher and pane sweep need of Herdr: the client below, or a fake in tests. */
export type HerdrIO = Pick<
  Herdr,
  | "ensureWorkspace"
  | "workspaces"
  | "tabs"
  | "createTab"
  | "panes"
  | "layout"
  | "splitPane"
  | "renamePane"
  | "runInPane"
  | "closePane"
  | "closeTab"
>;

export class Herdr {
  private readonly socket: string;
  private readonly bin: string;
  constructor(socket = socketPath(), bin = herdrBin()) {
    this.socket = socket;
    this.bin = bin;
  }

  request<T>(method: string, params: Record<string, unknown>, timeoutMs = 30_000): Promise<T> {
    const id = `radar-${process.pid}-${++seq}`;
    return new Promise((resolve, reject) => {
      const c = createConnection(this.socket);
      let buf = "";
      const timer = setTimeout(() => {
        c.destroy();
        reject(new HerdrError(`${method}: no reply in ${timeoutMs} ms`));
      }, timeoutMs);
      const done = (e: Error | null, v?: T) => {
        clearTimeout(timer);
        c.destroy();
        e ? reject(e) : resolve(v as T);
      };
      c.setEncoding("utf8");
      c.on("error", (e) => done(new HerdrError(`${method}: ${e.message} (is herdr running? socket ${this.socket})`)));
      c.on("data", (chunk: string) => {
        buf += chunk;
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          nl = buf.indexOf("\n");
          let m: { id?: string; result?: T; error?: { code: string; message: string } };
          try {
            m = JSON.parse(line);
          } catch {
            continue;
          }
          if (m.id !== id && !(m.error && m.id == null)) continue;
          if (m.error) return done(new HerdrError(`${method}: ${m.error.code}: ${m.error.message}`));
          return done(null, m.result as T);
        }
      });
      c.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  async workspaces(): Promise<WorkspaceInfo[]> {
    return (await this.request<{ workspaces: WorkspaceInfo[] }>("workspace.list", {})).workspaces;
  }

  /** The workspace labelled `label`, created (unfocused, in `cwd`) if there isn't one. */
  async ensureWorkspace(
    label: string,
    cwd: string,
    env: Record<string, string> = {},
  ): Promise<{ workspace: WorkspaceInfo; created: boolean; rootPane?: PaneInfo }> {
    const found = (await this.workspaces()).find((w) => w.label === label);
    if (found) return { workspace: found, created: false };
    const r = await this.request<{ workspace: WorkspaceInfo; root_pane: PaneInfo }>("workspace.create", {
      label,
      cwd,
      env,
      focus: false,
    });
    return { workspace: r.workspace, created: true, rootPane: r.root_pane };
  }

  async tabs(workspaceId: string): Promise<TabInfo[]> {
    return (await this.request<{ tabs: TabInfo[] }>("tab.list", { workspace_id: workspaceId })).tabs;
  }

  async createTab(workspaceId: string, label: string, cwd: string, env: Record<string, string>): Promise<{ tab: TabInfo; pane: PaneInfo }> {
    const r = await this.request<{ tab: TabInfo; root_pane: PaneInfo }>("tab.create", {
      workspace_id: workspaceId,
      label,
      cwd,
      env,
      focus: false,
    });
    return { tab: r.tab, pane: r.root_pane };
  }

  async renameTab(tabId: string, label: string): Promise<void> {
    await this.request("tab.rename", { tab_id: tabId, label });
  }

  async closeTab(tabId: string): Promise<void> {
    await this.request("tab.close", { tab_id: tabId });
  }

  async focusWorkspace(workspaceId: string): Promise<void> {
    await this.request("workspace.focus", { workspace_id: workspaceId });
  }

  async panes(workspaceId: string): Promise<PaneInfo[]> {
    return (await this.request<{ panes: PaneInfo[] }>("pane.list", { workspace_id: workspaceId })).panes;
  }

  /** Splits `target` and returns the new pane (unfocused, so it never steals the person's cursor). */
  async splitPane(target: string, direction: "right" | "down", cwd: string, env: Record<string, string>): Promise<PaneInfo> {
    return (await this.request<{ pane: PaneInfo }>("pane.split", { target_pane_id: target, direction, cwd, env, focus: false })).pane;
  }

  async renamePane(paneId: string, label: string): Promise<void> {
    await this.request("pane.rename", { pane_id: paneId, label });
  }

  /** Closes one pane; closing a tab's last pane closes the tab. */
  async closePane(paneId: string): Promise<void> {
    await this.request("pane.close", { pane_id: paneId });
  }

  async layout(paneId: string): Promise<{ panes: { pane_id: string; rect: { width: number; height: number } }[] }> {
    return (
      await this.request<{ layout: { panes: { pane_id: string; rect: { width: number; height: number } }[] } }>("pane.layout", {
        pane_id: paneId,
      })
    ).layout;
  }

  async paneExists(paneId: string): Promise<boolean> {
    try {
      await this.request("pane.get", { pane_id: paneId });
      return true;
    } catch (e) {
      if (e instanceof HerdrError && /not.?found|unknown|no such/i.test(e.message)) return false;
      throw e;
    }
  }

  /** Types `command` and Enter into the pane's shell (`herdr pane run`). Retries briefly while a new pane's shell is
   * still starting. */
  async runInPane(paneId: string, command: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const r = run(this.bin, ["pane", "run", paneId, command], { timeoutMs: 20_000 });
      if (r.ok) return;
      const why = (r.stderr || r.stdout).trim();
      if (attempt >= 10 || !/busy|not ready|prompt|available/i.test(why)) throw new HerdrError(`pane run ${paneId}: ${why}`);
      await new Promise((res) => setTimeout(res, 500));
    }
  }
}
