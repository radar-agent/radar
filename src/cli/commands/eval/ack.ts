// `radar eval ack <invariant>… | --all`: the person has seen a broken invariant, so Home stops listing it until it
// breaks again (src/evals/acks.ts). The person's only: refused to agents by the policy and by the code.
import { acknowledgeInvariants } from "../../../evals/acks.ts";
import { local } from "../../../lib/time.ts";
import { bool, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "eval ack",
  help: "radar eval ack <invariant>… | --all            you've seen a broken invariant: Home stops listing it until it breaks again",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const all = bool(a, "all");
    if (!all && !a.pos.length) throw new UsageError("radar eval ack <invariant>… | --all");
    const acked = acknowledgeInvariants(c.db, c.actor, all ? "all" : a.pos.map((invariant) => ({ invariant })));
    if (bool(a, "json")) return out(JSON.stringify(acked, null, 2));
    if (!acked.length) return out("Nothing to acknowledge: every break of those is acknowledged already.");
    out(
      [
        ...acked.map((x) => `Acknowledged ${x.invariant}: its breaks through ${local(x.through)}.`),
        "Home shows it again if it breaks after that; radar eval invariants and the event log keep every break.",
      ].join("\n"),
    );
    return 0;
  },
});
