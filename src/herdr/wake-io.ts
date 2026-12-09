// Herdr as the way into the lead's tab (LeadIO, src/lead/deliver.ts): find the lead's pane ("radar" in Radar's
// workspace, or the pane `radar lead` itself runs in), read its screen, type into it, press keys.

import { spawnSync } from "node:child_process";
import type { LeadIO, LeadPane } from "../lead/deliver.ts";
import { run } from "../lib/run.ts";
import { type Herdr, herdrBin } from "./client.ts";

export class HerdrWakeIO implements LeadIO {
  private readonly herdr: Herdr;
  private readonly workspace: string;
  private readonly bin: string;
  private readonly pane: string | null;
  /** `pane`: always this pane (the one `radar lead` runs in), rather than the radar tab's. */
  constructor(herdr: Herdr, workspace: string, bin = herdrBin(), pane: string | null = null) {
    this.herdr = herdr;
    this.workspace = workspace;
    this.bin = bin;
    this.pane = pane;
  }

  /** The pane this process runs in, inside Herdr; null outside it (or when Herdr doesn't answer). */
  static currentPane(bin = process.env.HERDR_BIN_PATH || "herdr"): string | null {
    if (process.env.HERDR_ENV !== "1") return null;
    const r = spawnSync(bin, ["pane", "current"], { encoding: "utf8", timeout: 5_000 });
    return /"pane_id"\s*:\s*"([^"]+)"/.exec(r.stdout ?? "")?.[1] ?? null;
  }

  private panes(): { pane_id: string; tab_id: string; agent_status?: string }[] | null {
    const r = run(this.bin, ["pane", "list"], { timeoutMs: 10_000 });
    if (!r.ok) return null;
    return (JSON.parse(r.stdout) as { result: { panes: { pane_id: string; tab_id: string; agent_status?: string }[] } }).result.panes;
  }

  async leadPane(): Promise<LeadPane | null> {
    if (this.pane) {
      const p = this.panes()?.find((x) => x.pane_id === this.pane);
      return p ? { id: p.pane_id, agentStatus: p.agent_status ?? "unknown" } : null;
    }
    const ws = (await this.herdr.workspaces()).find((w) => w.label === this.workspace);
    if (!ws) return null;
    const tab = (await this.herdr.tabs(ws.workspace_id)).find((t) => t.label === "radar");
    if (!tab) return null;
    const p = this.panes()?.find((x) => x.tab_id === tab.tab_id);
    return p ? { id: p.pane_id, agentStatus: p.agent_status ?? "unknown" } : null;
  }

  async screen(paneId: string): Promise<string> {
    const r = run(this.bin, ["pane", "read", paneId, "--source", "visible", "--format", "ansi"], { timeoutMs: 10_000 });
    return r.ok ? r.stdout : "";
  }

  /** Types `text` without sending it. Text over several lines goes as one bracketed paste, so a line break inside it
   *  isn't taken as Enter. */
  async type(paneId: string, text: string): Promise<void> {
    const typed = text.includes("\n") ? `\x1b[200~${text}\x1b[201~` : text;
    // `--`: a message starting with `-` is text to type, never an option of Herdr's.
    const t = run(this.bin, ["pane", "send-text", paneId, "--", typed], { timeoutMs: 10_000 });
    if (!t.ok) throw new Error(`couldn't type into the lead's tab: ${t.stderr.trim()}`);
  }

  async keys(paneId: string, keys: string[]): Promise<void> {
    const t = run(this.bin, ["pane", "send-keys", paneId, ...keys], { timeoutMs: 10_000 });
    if (!t.ok) throw new Error(`couldn't press ${keys.join(" ")} in the lead's tab: ${t.stderr.trim()}`);
  }

  /** One line and Enter in one call (`herdr pane run` queues them together). */
  async run(paneId: string, line: string): Promise<void> {
    // A line starting with `-` would read as an option of Herdr's: typed, then Enter.
    if (line.startsWith("-")) {
      await this.type(paneId, line);
      return this.keys(paneId, ["enter"]);
    }
    const t = run(this.bin, ["pane", "run", paneId, line], { timeoutMs: 20_000 });
    if (!t.ok) throw new Error(`couldn't send a line into the lead's tab: ${(t.stderr || t.stdout).trim()}`);
  }
}
