// `radar review <file|draft:id> --brief "…"`: a fresh-eyes review against a brief (src/stance/evals.ts).
import { existsSync, readFileSync } from "node:fs";
import { review } from "../../stance/evals.ts";
import { getDraft } from "../../voices/drafts.ts";
import { bool, flag, need, readInput, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "review",
  help: 'radar review <file|draft:id> --brief "…"   fresh-eyes review against a brief',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const target = need(a.pos[0], "file or draft:id");
    const d = target.startsWith("draft:") ? getDraft(c.db, target.slice(6)) : null;
    const artifact = d ? (existsSync(d.path) ? readFileSync(d.path, "utf8") : d.text) : readInput(target);
    const brief = flag(a, "brief") ?? d?.brief;
    if (!brief) throw new UsageError("--brief: what was it supposed to do?");
    const v = review({ ...c }, { artifact, brief, label: target });
    if (bool(a, "json")) return out(JSON.stringify(v, null, 2));
    return out(
      [
        `${v.verdict.toUpperCase()}: ${v.summary}`,
        ...v.issues.map((i) => `  [${i.severity}] ${i.where}: ${i.what}${i.evidence ? ` (${i.evidence})` : ""}`),
        `(kept as source ${v.source})`,
      ].join("\n"),
    );
  },
});
