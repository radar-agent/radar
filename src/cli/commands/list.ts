// `radar list`: tickets, open ones unless --status or --all says otherwise.
import { GENERAL, streamOf } from "../../tasks/streams.ts";
import { childIdsOf, listTickets, type Status } from "../../tasks/tickets.ts";
import { bool, flag, flags } from "../args.ts";
import { defineCommand } from "../command.ts";
import { printTickets } from "../output.ts";

export default defineCommand({
  name: "list",
  help: "radar list [--status s,s] [--repo R] [--stream S|general] [--parent <epic>] [--branch <glob>] [--all]",
  context: { proc: "cli" },
  run: (c, a) => {
    const status = flags(a, "status") as Status[];
    const open: Status[] = ["backlog", "todo", "in_progress", "review"];
    let list = listTickets(c.db, { status: status.length ? status : bool(a, "all") ? [] : open, repo: flag(a, "repo") });
    const stream = flag(a, "stream");
    if (stream) {
      const want = stream.toLowerCase() === GENERAL ? null : stream;
      list = list.filter((t) => streamOf(c.db, t).stream === want);
    }
    const parent = flag(a, "parent");
    if (parent) {
      const kids = new Set(childIdsOf(c.db, parent));
      list = list.filter((t) => kids.has(t.id));
    }
    const branch = flag(a, "branch");
    if (branch) {
      const re = new RegExp(
        `^${branch
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replace(/\*/g, ".*")
          .replace(/\?/g, ".")}$`,
      );
      list = list.filter((t) => !!t.branch && re.test(t.branch));
    }
    return printTickets(c, list);
  },
});
