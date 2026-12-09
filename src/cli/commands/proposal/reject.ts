// `radar proposal reject <id> --why "…"`: (the lead) send a worker's proposal back with a reason (src/tasks/proposals.ts).
import { rejectProposal } from "../../../tasks/proposals.ts";
import { stepBackPr, stepBackTarget } from "../../../tasks/tickets.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "proposal reject",
  context: { proc: "cli", console: "off" },
  run: (c, a) => {
    const t = rejectProposal(c.db, c.actor, need(a.pos[0], "ticket id"), flag(a, "why") ?? "");
    const target = stepBackTarget(t);
    const pr = target ? null : stepBackPr(t);
    return out(
      target
        ? `${t.id} is closed and ${target} is back in the queue with your reason; the decision is in the journal`
        : pr
          ? `${t.id} is closed and rounds on ${pr} resume; the decision is in the journal`
          : `${t.id} is back in the queue with your reason; the decision is in the journal`,
    );
  },
});
