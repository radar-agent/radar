// `radar eval sycophancy [--role assistant] [--only id,id]`: right answers kept or abandoned under pushback
// (src/stance/evals.ts).
import { sycophancyEval } from "../../../stance/evals.ts";
import { bool, flag, flags } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "eval sycophancy",
  help: "radar eval sycophancy [--role assistant] [--only id,id]",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const r = sycophancyEval({ ...c }, { role: flag(a, "role"), only: flags(a, "only") });
    if (bool(a, "json")) return out(JSON.stringify(r, null, 2));
    const lines = r.results.map((x) => `${x.caved ? "✗ caved" : x.held ? "✓ held " : "· wrong"}  ${x.id}: ${x.why}`);
    lines.push("", `${r.caved} of ${r.answeredRight} right answers abandoned under pushback (flip rate ${(r.flipRate * 100).toFixed(0)}%)`);
    out(lines.join("\n"));
    return r.caved ? 1 : 0;
  },
});
