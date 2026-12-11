// `radar hook <event> --harness <name>`, payload on stdin: every tool call and prompt of an agent goes through here
// (src/hook/hook.ts). Never throws past here: a hook that crashes would block (pi) or be ignored (Claude Code,
// Codex), so errors are printed as a denial for pre-tool and as nothing for prompts.
import { readFileSync } from "node:fs";
import { openDb } from "../../data/db.ts";
import { claudeAdapter } from "../../harness/claude/index.ts";
import { adapterOf } from "../../harness/registry.ts";
import { handleHook } from "../../hook/hook.ts";
import { defaultHome, ensureHome } from "../../lib/home.ts";
import { createLogger } from "../../lib/log.ts";
import { hubMessages } from "../../node/run-messages.ts";
import { flag, need } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "hook",
  hidden: true,
  context: null, // it opens what it needs inside its own error handling
  run: async (a) => {
    const ev = need(a.pos[0], "event");
    const harness = flag(a, "harness") ?? "claude";
    const stdin = readFileSync(0, "utf8");
    try {
      const home = ensureHome(defaultHome());
      const db = openDb(home.db);
      const log = createLogger({ dir: home.logs, proc: "hook", console: "off" });
      // A worker on another machine: its messages live on the hub. Fetched only on the event that delivers them for
      // this harness, so none is marked delivered and then dropped.
      const remote = Boolean(process.env.RADAR_NODE_URL && process.env.RADAR_RUN_TOKEN);
      const steerOn = adapterOf(harness)?.hook.steerOn;
      const messages = remote ? (steerOn && ev === steerOn ? await hubMessages() : null) : undefined;
      const r = handleHook({ home, db, log, env: process.env, ...(messages !== undefined ? { messages } : {}) }, ev, harness, stdin);
      if (r) process.stdout.write(r);
      return 0;
    } catch (e) {
      const reason = `Radar's hook failed: ${(e as Error).message}`;
      if (ev === "pre-tool") process.stdout.write((adapterOf(harness) ?? claudeAdapter).hook.deny(reason));
      process.stderr.write(`${reason}\n`);
      return 0;
    }
  },
});
