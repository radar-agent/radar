// `radar digest`: what needs you from memory: proposed rules, flags from the sleep pass (src/learn/sleep.ts).
import { digest } from "../../learn/sleep.ts";
import { local } from "../../lib/time.ts";
import { bool } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "digest",
  help: "radar digest                     what needs you: proposed rules, flags from the sleep pass",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const d = digest(c.db);
    if (bool(a, "json")) return out(JSON.stringify(d, null, 2));
    const lines = [
      d.lastSleep
        ? `last sleep pass: ${local(d.lastSleep.at)} (${d.lastSleep.status}; ${d.lastSleep.note ?? ""})`
        : "the sleep pass hasn't run yet (radar sleep)",
      "",
      d.proposed.length
        ? `rules waiting for you (accept: radar patch rule <id> --status accepted; reject: --status retired):`
        : "no rules waiting for you",
      ...d.proposed.map((r) => `  ${r.id}  [${r.domain}, ${r.scope}] ${r.statement}  (${r.evidence.length} pieces of evidence)`),
      d.nearly.length ? `\nnearly ready (one more piece of evidence):` : "",
      ...d.nearly.map((r) => `  ${r.id}  [${r.scope}] ${r.statement}`),
      d.flags.length ? `\nflags (radar flag accept|reject <n>):` : "",
      ...d.flags.map(
        (f) =>
          `  ${f.id}  ${f.target}: ${(f.payload as { why?: string }).why ?? ""} → ${(f.payload as { suggest?: string }).suggest ?? ""}`,
      ),
    ];
    return out(lines.filter((l) => l !== "").join("\n"));
  },
});
