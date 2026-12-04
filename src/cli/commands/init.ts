// `radar init`: Radar's home and config, the harness its agents run on, and what you need installed; then, in a
// terminal, an offer to meet (or see the demo).
import { createInterface } from "node:readline/promises";
import { openDb } from "../../data/db.ts";
import { loadConfig, writeDefaultConfig } from "../../lib/config.ts";
import { defaultHome, ensureHome } from "../../lib/home.ts";
import { chooseHarness, prerequisites } from "../../onboarding/onboarding.ts";
import { type Args, bool, flag, UsageError } from "../args.ts";
import { defineCommand, invoke } from "../command.ts";
import { out } from "../output.ts";
import demo from "./demo.ts";
import meet from "./meet.ts";

export default defineCommand({
  name: "init",
  help: `radar init [--harness claude|pi|codex|grok] [--no-meet]   create ~/.radar, write a default config, check what you
                              need installed; --harness: which agent runs Radar's agents (default: the first installed,
                              pi, then Claude Code, then the rest)`,
  context: null, // it makes the home the context lives in
  run: async (a) => {
    const home = ensureHome(defaultHome());
    openDb(home.db);
    const cfgPath = writeDefaultConfig(home);
    const want = flag(a, "harness");
    if (want) {
      try {
        chooseHarness(home, want);
      } catch (e) {
        throw new UsageError((e as Error).message);
      }
    }
    const checks = prerequisites(loadConfig(home));
    const lines = [
      `Radar's home is ${home.root} (your config, memory and work live here; nothing goes in the app).`,
      `config: ${cfgPath}`,
      "",
      ...checks.flatMap((p) => [`${p.ok ? "✓" : "✗"} ${p.what}`, ...(p.fix ? [`    fix: ${p.fix}`] : [])]),
      "",
      checks.every((p) => p.ok)
        ? "Ready. Next:  radar meet   (get to know each other, ~5 min)\n              radar demo   (a tiny project with a bug; watch an agent fix it)"
        : "Fix the ✗ items above, then run: radar demo",
    ];
    out(lines.join("\n"));
    if (!checks.every((p) => p.ok)) return 1;
    if (!process.stdin.isTTY || !process.stdout.isTTY || bool(a, "no-meet")) return 0;
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question("\nRadar works best when it knows you. Talk for about five minutes now? [Y/n/demo] "))
      .trim()
      .toLowerCase();
    rl.close();
    const none: Args = { pos: [], flags: new Map() };
    if (answer.startsWith("d")) return await invoke(demo, none);
    if (answer.startsWith("n")) return out("Whenever you're ready: radar meet. To see it work first: radar demo, then radar.");
    return await invoke(meet, none);
  },
});
