// `radar ready`: unblocked tickets, best first.
import { nowMs } from "../../lib/time.ts";
import { readyTickets } from "../../tasks/tickets.ts";
import { flag } from "../args.ts";
import { defineCommand } from "../command.ts";
import { printTickets } from "../output.ts";

export default defineCommand({
  name: "ready",
  help: "radar ready [--repo R]        unblocked tickets, best first",
  context: { proc: "cli" },
  run: (c, a) => printTickets(c, readyTickets(c.db, nowMs(), { repo: flag(a, "repo") })),
});
