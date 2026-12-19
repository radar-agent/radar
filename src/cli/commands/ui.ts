// `radar ui [--open] [--port N] [--style S]`: the web UI (src/ui/server.ts).
import { spawnSync } from "node:child_process";
import { Herdr } from "../../herdr/client.ts";
import { HerdrWakeIO } from "../../herdr/wake-io.ts";
import { RESTART_EXIT, watchCode } from "../../lib/restart.ts";
import { loadTokens } from "../../styles/tokens.ts";
import { startUi } from "../../ui/server.ts";
import { bool, flag } from "../args.ts";
import { defineCommand } from "../command.ts";
import { actorOf } from "../context.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "ui",
  help: "radar ui [--open] [--port N] [--style S]   the web UI: inbox, board, work graph, workstreams, memory, rules, repos, every record",
  context: { proc: "ui", console: "info" },
  run: async (c, a) => {
    // The UI acts with the person's authority (a message from it is typed into Radar's tab as theirs), and its link
    // carries the session: an agent, the lead included, never starts one (its token file is a secret to the policy).
    if (c.actor !== actorOf({}))
      throw new Error(
        "the web UI is the person's: it acts with their authority, so agents don't start it. Tell the person what to look at, and they'll run radar ui",
      );
    const port = flag(a, "port") !== undefined ? Number(flag(a, "port")) : c.cfg.uiPort;
    // --style pins one for this run; otherwise the page follows the uiStyle setting as it changes.
    const style = flag(a, "style");
    loadTokens(c.home, style ?? c.cfg.uiStyle); // fail now, with the style's name, not on the first page load
    // The Radar panel types the person's messages into Radar's tab through Herdr, as the waker does (src/lead/chat.ts).
    const { url, close } = await startUi(c, { port, ...(style ? { style } : {}), leadIO: new HerdrWakeIO(new Herdr(), c.cfg.workspace) });
    // Logged without its token: agents read the logs.
    c.log.info("ui.up", `Radar's UI is at ${url.replace(/\?token=.*$/, "")}`);
    out(`\nOpen: ${url}\n(the link carries a one-time token; it's only reachable from this machine. Ctrl-C stops it.)\n`);
    if (bool(a, "open")) spawnSync(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore" });
    // Until Radar's code changes on disk: then it restarts on the new (src/lib/restart.ts); open pages reconnect.
    await new Promise<void>((resolve) => watchCode({ what: "the web UI's server", log: c.log, onNew: resolve }));
    close();
    return RESTART_EXIT;
  },
});
