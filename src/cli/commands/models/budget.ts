// `radar models budget <connection> --day|--week|--month <usd> [--hold] | --clear`: a spending cap.
import type { Budget } from "../../../harness/catalog.ts";
import { bool, flag, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { change, MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models budget",
  help: "radar models budget <connection> --day|--week|--month <usd> [--hold] | --clear   a spending cap (warns; --hold holds)",
  context: MODELS_CONTEXT,
  run: (c, a) => {
    const conn = need(a.pos[0], "connection");
    if (bool(a, "clear")) return change(c, [{ op: "budgets", connection: conn, budgets: [] }], `${conn}: no spending caps.`);
    const budgets: Budget[] = (["day", "week", "month"] as const)
      .filter((w) => flag(a, w))
      .map((w) => ({ window: w, usd: Number(flag(a, w)), action: bool(a, "hold") ? "hold" : "warn" }));
    if (!budgets.length) throw new UsageError("radar models budget <connection> --day|--week|--month <usd> [--hold]");
    return change(
      c,
      [{ op: "budgets", connection: conn, budgets }],
      `${conn}: ${budgets.map((b) => `$${b.usd} a ${b.window}`).join(", ")}, ${bool(a, "hold") ? "holding the connection when reached" : "warning when reached"}. The provider's own limits still apply.`,
    );
  },
});
