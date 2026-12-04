// `radar rule depart <rule id> --why "…"`: a worker breaking one of the person's rules says why (src/memory/departures.ts).
import { departRule } from "../../../memory/departures.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "rule depart",
  context: { proc: "cli", console: "off" },
  run: (c, a) => {
    const r = departRule(c.db, c.actor, need(a.pos[0], "the rule's id"), flag(a, "why") ?? "", process.env.RADAR_TICKET ?? null);
    return out(`recorded: you departed from ${r.id} ("${r.statement.slice(0, 80)}"); the lead and the person see why`);
  },
});
