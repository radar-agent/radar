// `radar proposal accept <id> --why "…" [--brief "…"]`: (the lead) queue a worker's proposal (src/tasks/proposals.ts).
import { acceptProposal } from "../../../tasks/proposals.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "proposal accept",
  help: 'radar proposal accept <id> --why "…" [--brief "…"] | reject <id> --why "…"   (the lead) decide a worker\'s proposal',
  context: { proc: "cli", console: "off" },
  run: (c, a) => {
    const t = acceptProposal(c.db, c.actor, need(a.pos[0], "ticket id"), flag(a, "why") ?? "", flag(a, "brief"));
    return out(`${t.id} is ${t.status}${t.status === "todo" ? " on the revised brief" : ""}; the decision is in the journal`);
  },
});
