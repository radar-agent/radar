// `radar ask "<question>"`: a question an agent can't decide (a worker's goes to the lead first; src/inbox/asks.ts).
import { askFromWorker } from "../../conductor/worker.ts";
import { parseOption } from "../../inbox/asks.ts";
import { flag, need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "ask",
  help: 'radar ask "<question>" [--why "…"] [--option "choice | cost | risk"]... [--recommend N] [--see ref]... [--ticket id]',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const ticket = flag(a, "ticket") ?? (process.env.RADAR_EPOCH ? process.env.RADAR_TICKET : undefined) ?? null;
    const options = (a.flags.get("option") ?? []).map(parseOption);
    const rec = flag(a, "recommend");
    const ask = askFromWorker(
      c,
      c.actor,
      {
        ticket,
        question: need(a.pos.join(" "), "question"),
        why: flag(a, "why") ?? "",
        options,
        recommend: rec === undefined ? null : Number(rec) - 1,
        context: a.flags.get("see") ?? [],
      },
      { ticket: process.env.RADAR_TICKET ?? null, epoch: process.env.RADAR_EPOCH ? Number(process.env.RADAR_EPOCH) : null },
    );
    return out(`${ask.id}: asked${ticket ? ` (ticket ${ticket} waits on the answer)` : ""}`);
  },
});
