// `radar sleep [--no-infer]`: consolidate memory now (also scheduled from the conductor; src/learn/sleep.ts).
import { runSleep } from "../../learn/sleep.ts";
import { bool } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "sleep",
  help: "radar sleep [--no-infer]         consolidate memory now (also scheduled from the conductor)",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const r = runSleep({ ...c }, { infer: !bool(a, "no-infer") });
    return out(
      `${r.run}: mined ${r.mined} edit(s); ${r.deltas.length} change(s) (${r.deltas.filter((d) => d.status === "proposed").length} flagged for you: radar digest)${r.error ? `\nerror: ${r.error}` : ""}`,
    );
  },
});
