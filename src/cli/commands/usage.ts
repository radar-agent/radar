// `radar usage [--by …]`: tokens, cost and starting-context size, from the usage ledger (src/usage/).
import { formatWaste, wasteOf } from "../../usage/insights.ts";
import { foldLead } from "../../usage/lead.ts";
import { BY, type By, fmtTokens, formatReport, usageReport, usageTotals } from "../../usage/report.ts";
import { bool, flag, sinceFlag, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "usage",
  help: [
    "radar usage                      fresh tokens, cache reads, cost and starting-context size per role and harness",
    `radar usage --by role|repo|stream|epic|config|connection|model|effort|kind|harness|machine|ticket|run|day|tool|program|section
    [--since 24h|7d|all] [--ticket id | --run id#epoch] [--stream s] [--epic id] [--role r] [--repo r] [--kind k] [--harness h] [--json]
                                 where the tokens and time went, from the usage ledger: fresh tokens and cache reads apart,
                                 what Radar couldn't pin as Unattributed (a filter of '(unattributed)' selects it), from
                                 where the ledger covers every run`,
    `radar usage --by waste [--since 7d] [scope flags as above]
                                 spend on runs that bought nothing: reaped after a hand-back, cut short by an infrastructure
                                 failure, PR rounds that pushed no commits or only re-ran checks`,
  ],
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const by = flag(a, "by");
    const scoped = ["by", "since", "ticket", "run", "stream", "epic", "role", "repo", "kind", "harness"].some(
      (k) => flag(a, k) !== undefined,
    );
    if (!scoped) {
      // Per run, with cost: what holds and spending caps read.
      const rows = usageTotals(c.db);
      if (!rows.length) return out("no agent runs recorded yet");
      for (const r of rows)
        process.stdout.write(
          `${String(r.harness).padEnd(7)} ${String(r.role).padEnd(14)} runs ${String(r.runs).padStart(4)}  fresh ${fmtTokens(Number(r.input) + Number(r.cache_write) + Number(r.output)).padStart(7)}  cache reads ${fmtTokens(Number(r.cache_read)).padStart(7)}  $${r.usd}  start context ~${r.avg_context} tok\n`,
        );
      return out(
        `\nfresh = input + cache writes + output; cache reads apart\nwhere the tokens went: radar usage --by ${BY.join("|")}|waste [--since 24h]`,
      );
    }
    // Radar's own conversation is folded as it goes (the conductor, every few minutes): bring it up to now first.
    try {
      foldLead(c, { force: true });
    } catch {}
    const dim = (by ?? "role") as By | "waste";
    if (dim !== "waste" && !(BY as readonly string[]).includes(dim)) throw new UsageError(`--by is one of ${BY.join(", ")}, waste`);
    const run = flag(a, "run");
    const [runTicket, runEpoch] = run ? run.split("#") : [];
    if (run && (!runTicket || !runEpoch || !/^\d+$/.test(runEpoch)))
      throw new UsageError("--run takes <ticket>#<epoch> (radar usage --by run lists them)");
    if (dim === "waste") {
      const w = wasteOf(
        c.db,
        {
          range: "all",
          ...(run ? { run } : {}),
          ticket: run ? undefined : flag(a, "ticket"),
          stream: flag(a, "stream"),
          epic: flag(a, "epic"),
          role: flag(a, "role"),
          repo: flag(a, "repo"),
          kind: flag(a, "kind"),
        },
        { since: sinceFlag(flag(a, "since") ?? (run || flag(a, "ticket") ? "all" : "7d")), until: null },
      );
      if (bool(a, "json")) return out(JSON.stringify(w, null, 2));
      return out(formatWaste(w));
    }
    const report = usageReport(c.db, dim, {
      since: sinceFlag(flag(a, "since") ?? (run || flag(a, "ticket") ? "all" : "24h")),
      ticket: runTicket ?? flag(a, "ticket"),
      epoch: runEpoch ? Number(runEpoch) : undefined,
      stream: flag(a, "stream"),
      epic: flag(a, "epic"),
      role: flag(a, "role"),
      repo: flag(a, "repo"),
      kind: flag(a, "kind"),
      harness: flag(a, "harness"),
    });
    if (bool(a, "json")) return out(JSON.stringify(report, null, 2));
    return out(formatReport(report));
  },
});
