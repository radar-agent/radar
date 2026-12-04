// `radar trunk land <ticket> [--onto <trunk>] [--push]`: the ticket's own commits onto its trunk.
import { landOnTrunk, pushFastForward } from "../../../pool/trunk.ts";
import { bool, flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trunk land",
  help: `radar trunk land <ticket> [--onto <trunk>] [--push]       the ticket's own commits onto its trunk (also a done
                                                          ticket that never landed); --push fast-forwards after`,
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = need(a.pos[0], "the ticket");
    const r = landOnTrunk(c, id, flag(a, "onto"));
    c.log.info("ticket.landed", `${id} landed on ${r.onto}: ${r.commits.length} commit(s), now ${r.to.slice(0, 9)}`, { task: id });
    const said = `${id} landed on ${r.onto}: ${r.commits.length} commit(s), ${r.from.slice(0, 9)} → ${r.to.slice(0, 9)}.`;
    if (!bool(a, "push")) return out(`${said} Not pushed.`);
    const p = pushFastForward(c, r.onto, flag(a, "repo"));
    return out(`${said} ${p.pushed ? `Pushed (fast-forward) ${p.to.slice(0, 9)}.` : "The remote already had it."}`);
  },
});
