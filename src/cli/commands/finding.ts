// `radar finding <id> fixed|refuted|filed|duplicate --why "…"`: (a worker) what it did about a review finding.
import { Type } from "typebox";
import { setOutcome } from "../../review/gate.ts";
import { flag, need, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "finding",
  help: 'radar finding <id> fixed|refuted|filed|duplicate --why "…"   (a worker) what you did about a review finding',
  tool: {
    doc: "Say what you did about a review finding on your change.",
    pos: ["id", "outcome"],
    params: Type.Object({
      id: Type.String({ description: "The finding's id (f-…)." }),
      outcome: Type.Union([Type.Literal("fixed"), Type.Literal("refuted"), Type.Literal("filed"), Type.Literal("duplicate")]),
      why: Type.String({ description: "How you fixed it, why it's wrong, or where it's filed." }),
    }),
  },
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
