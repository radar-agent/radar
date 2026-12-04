// `radar metrics [--days 30]`: the development loop's numbers, per role (src/review/learn.ts).
import { loopMetrics } from "../../review/learn.ts";
import { flag } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "metrics",
  help: "radar metrics [--days 30]     the development loop's numbers: cost, rounds, repeats, step-backs, proposals, restarts",
  context: { proc: "cli", console: "off" },
  run: (c, a) => {
    const days = Number(flag(a, "days") ?? 30);
    const ms = loopMetrics(c.db, days);
    if (!ms.length) return out(`Nothing to measure in the last ${days} days yet.`);
    const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);
    return out(
      [
        `The development loop, last ${days} days (the first weeks are the baseline the thresholds get tuned from)`,
        `${"role".padEnd(12)} ${"tickets".padStart(7)} ${"$/ticket".padStart(8)} ${"reviews".padStart(7)} ${"blocked".padStart(7)} ${"repeat".padStart(6)} ${"fixed".padStart(5)} ${"rejected".padStart(8)} ${"step-backs".padStart(10)} ${"proposals".padStart(9)} ${"restarts".padStart(8)}`,
        ...ms.map(
          (m) =>
            `${m.role.padEnd(12)} ${String(m.tickets).padStart(7)} ${`$${m.costPerTicket.toFixed(2)}`.padStart(8)} ${String(m.reviews).padStart(7)} ${String(m.blockedRounds).padStart(7)} ${pct(m.repeatRate).padStart(6)} ${pct(m.resolutionRate).padStart(5)} ${pct(m.verifierRejectRate).padStart(8)} ${String(m.stepBacks).padStart(10)} ${`${m.proposals}${m.proposalsRejected ? ` (${m.proposalsRejected} rej)` : ""}`.padStart(9)} ${String(m.restarts).padStart(8)}`,
        ),
        "",
        "repeat: findings back in a place already flagged · fixed: blocking findings fixed, of those with an outcome · rejected: findings the verifier threw out",
      ].join("\n"),
    );
  },
});
