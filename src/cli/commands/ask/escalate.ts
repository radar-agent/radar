// `radar ask escalate <ask-id> --why "…" [--recommend N]`: the lead passes a worker's ask on to the person.
import { escalateAsk } from "../../../inbox/asks.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "ask escalate",
  help: 'radar ask escalate <ask-id> --why "…" [--recommend N]   the lead passes a worker\'s ask on to you',
  // Only with an ask's id: `radar ask escalate this?` is a question.
  accepts: (pos) => /^ask-/.test(pos[0] ?? ""),
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const rec = flag(a, "recommend");
    const r = escalateAsk(
      c.db,
      c.actor,
      a.pos[0] as string,
      need(flag(a, "why"), "--why: why it's the person's call, and what you already know"),
      { recommend: rec === undefined ? null : Number(rec) - 1 },
    );
    return out(`${r.id} is in the person's inbox${r.ticket ? `; ${r.ticket} waits on their answer` : ""}`);
  },
});
