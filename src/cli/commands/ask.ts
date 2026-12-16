// `radar ask "<question>"`: a question an agent can't decide (a worker's goes to the lead first; src/inbox/asks.ts).
import { Type } from "typebox";
import { askFromWorker } from "../../conductor/worker.ts";
import { parseOption } from "../../inbox/asks.ts";
import { getTicket } from "../../tasks/tickets.ts";
import { flag, need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "ask",
  text: { pos: 0, flags: ["option"] },
  help: 'radar ask "<question>" [--why "…"] [--option "choice | cost | risk"]... [--recommend N] [--see ref]... [--ticket id]',
  tool: {
    doc: "Ask your lead (today, Radar) a question you can't settle yourself; a worker's ticket waits on the answer.",
    pos: ["question"],
    params: Type.Object({
      question: Type.String(),
      why: Type.Optional(Type.String({ description: "Why it matters, and what you checked." })),
      option: Type.Optional(Type.Array(Type.String({ description: 'A choice: "choice | cost | risk".' }))),
      recommend: Type.Optional(Type.Integer({ minimum: 1, description: "Which option you'd pick, counting from 1." })),
      see: Type.Optional(Type.Array(Type.String({ description: "A reference that helps: a ticket, PR, file or link." }))),
      ticket: Type.Optional(Type.String({ description: "The ticket it's about, when it isn't your own." })),
    }),
  },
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
    // Only a ticket's own run asking pauses it (askFromWorker); anyone else's question is only linked to it.
    const waits = !!ticket && process.env.RADAR_TICKET === ticket && getTicket(c.db, ticket)?.outcome === "asked";
    return out(
      `${ask.id}: asked${ticket ? (waits ? ` (ticket ${ticket} waits on the answer: stop now and end your turn; the next run starts from your branch with the answer)` : ` (linked to ${ticket}, which carries on as it is: it isn't paused for the answer)`) : ""}`,
    );
  },
});
