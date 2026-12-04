// `radar finding <id> fixed|refuted|filed|duplicate --why "…"`: (a worker) what it did about a review finding.
import { setOutcome } from "../../review/gate.ts";
import { flag, need, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "finding",
  help: 'radar finding <id> fixed|refuted|filed|duplicate --why "…"   (a worker) what you did about a review finding',
  context: { proc: "cli", console: "off" },
  run: (c, a) => {
    const [id, outcome] = a.pos;
    try {
      setOutcome(
        c.db,
        c.actor,
        need(id, "the finding's id (f-…)"),
        need(outcome, "fixed | refuted | filed | duplicate"),
        flag(a, "why") ?? "",
      );
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
    return out(`${id}: ${outcome}`);
  },
});
