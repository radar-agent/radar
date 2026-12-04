// `radar list`: tickets, open ones unless --status or --all says otherwise.
import { listTickets, type Status } from "../../tasks/tickets.ts";
import { bool, flag, flags } from "../args.ts";
import { defineCommand } from "../command.ts";
import { printTickets } from "../output.ts";

export default defineCommand({
  name: "list",
  help: "radar list [--status s,s] [--repo R] [--all]",
  context: { proc: "cli" },
  run: (c, a) => {
    const status = flags(a, "status") as Status[];
    const open: Status[] = ["backlog", "todo", "in_progress", "review"];
    return printTickets(c, listTickets(c.db, { status: status.length ? status : bool(a, "all") ? [] : open, repo: flag(a, "repo") }));
  },
});
