// `radar eval invariants [--since 24h|all] [--only id,id]`: Radar's own processes against its rules, in the event log
// (src/evals/invariants.ts).
import { checkInvariants, INVARIANTS, type Violation } from "../../../evals/invariants.ts";
import { local } from "../../../lib/time.ts";
import { bool, flag, flags, sinceFlag, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "eval invariants",
  help: "radar eval invariants [--since 24h|all] [--only id,id]   check Radar's own processes against its rules, in the event log",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const s = flag(a, "since") ?? "24h";
    let from = 0;
    if (s !== "all") {
      try {
        from = sinceFlag(s);
      } catch {
        throw new UsageError("--since takes a duration (24h, 7d, 90m) or all");
      }
    }
    const found = checkInvariants(c.db, from, flags(a, "only"), c.cfg);
    if (bool(a, "json")) return out(JSON.stringify(found, null, 2));
    const by = new Map<string, Violation[]>();
    for (const x of found) by.set(x.invariant, [...(by.get(x.invariant) ?? []), x]);
    const lines = INVARIANTS.filter((i) => !flags(a, "only").length || flags(a, "only").includes(i.id)).map((i) => {
      const vs = by.get(i.id) ?? [];
      return [
        `${vs.length ? "✗" : "✓"} ${i.id}: ${i.says}`,
        ...vs.slice(0, 5).map((x) => `    ${local(x.at)}  ${x.what}`),
        ...(vs.length > 5 ? [`    … and ${vs.length - 5} more`] : []),
      ].join("\n");
    });
    lines.push(
      "",
      found.length
        ? `${found.length} violation(s) since ${s === "all" ? "the start" : local(from)}.`
        : `No violations since ${s === "all" ? "the start" : local(from)}.`,
    );
    out(lines.join("\n"));
    return found.length ? 1 : 0;
  },
});
