// `radar demo`: a tiny project with a bug, ready for a first run (src/onboarding/onboarding.ts).
import { join } from "node:path";
import { setupDemo } from "../../onboarding/onboarding.ts";
import { defineCommand } from "../command.ts";
import { poolCtx } from "../context.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "demo",
  help: "radar demo                    a tiny project with a bug, ready for your first run",
  context: { proc: "cli", console: "info" },
  run: (c) => {
    const d = setupDemo({ db: c.db, home: c.home, pc: poolCtx(c) });
    return out(
      [
        d.created ? "Set up a demo project with a bug in it:" : "The demo project is already set up:",
        `  repo   demo   (${join(c.home.root, "demo")}, one reusable checkout)`,
        `  ticket ${d.fix}   Fix the failing test`,
        `  ticket ${d.doc}   Document the fix   (blocked until the fix is done)`,
        "",
        "Now run:  radar",
        "Radar opens a workspace: the conductor tab picks up the ready ticket and starts an agent in its own tab, in its",
        "own checkout. Watch it find the bug, run the test and hand back. Then:",
        `  radar show ${d.fix}          what it did, in its own words`,
        `  radar status ${d.fix} done    approve it; the blocked ticket becomes ready and starts next`,
        "  radar pool                   one checkout, reused for both tickets",
      ].join("\n"),
    );
  },
});
