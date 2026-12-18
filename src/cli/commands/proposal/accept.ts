// `radar proposal accept <id> --why "…" [--brief "…"]`: (the lead) queue a worker's proposal (src/tasks/proposals.ts).
import { acceptWithRound } from "../../../prs/accept.ts";
import { stepBackTarget } from "../../../tasks/tickets.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "proposal accept",
  help: 'radar proposal accept <id> --why "…" [--brief "…"] | reject <id> --why "…"   (the lead) decide a worker\'s proposal',
  context: { proc: "cli", console: "off" },
  run: (c, a) => {
    const {
      ticket: t,
      pr,
      round,
      noRound,
      rebriefed,
    } = acceptWithRound(c.db, c.actor, need(a.pos[0], "ticket id"), flag(a, "why") ?? "", flag(a, "brief"));
    const target = stepBackTarget(t);
    const how = pr
      ? round
        ? `; ${round.id} runs the next round on ${pr} on the revised brief`
        : `; rounds on ${pr} resume${noRound ? ` (no round queued: ${noRound})` : ""}`
      : target
        ? `; ${target} is back on the queue${rebriefed ? " on the revised brief" : ""}`
        : t.status === "todo"
          ? rebriefed
            ? " on the revised brief"
            : ": its commits haven't shipped, so it hands back once more through review, which opens its PR or lands it"
          : "";
    return out(`${t.id} is ${t.status}${how}; the decision is in the journal`);
  },
});
