// `radar rule depart <rule id> --why "…" [--ticket <id>]`: an agent breaking one of the person's rules on purpose says
// why (src/memory/departures.ts).
import { departRule } from "../../../memory/departures.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "rule depart",
  help: "radar rule depart <rule id> --why \"…\" [--ticket <id>]   break one of the person's rules on purpose and say why (the lead and the person see it); a worker's own ticket by default",
  context: { proc: "cli", console: "off" },
  run: (c, a) => {
    const ticket = flag(a, "ticket") ?? process.env.RADAR_TICKET ?? null;
    const r = departRule(c.db, c.actor, need(a.pos[0], "the rule's id"), flag(a, "why") ?? "", ticket);
    return out(
      `recorded: you departed from ${r.id} ("${r.statement.slice(0, 80)}")${ticket ? ` on ${ticket}` : ""}; the lead and the person see why`,
    );
  },
});
