// `radar list`: tickets, open ones unless --status or --all says otherwise. `radar list <records>` (beliefs, notes…)
// lists those, as `radar get <records>` does, rather than ignoring the word and listing tickets.

import { resource } from "../../resources/registry.ts";
import { GENERAL, streamOf } from "../../tasks/streams.ts";
import { childIdsOf, listTickets, type Status } from "../../tasks/tickets.ts";
import { bool, flag, flags, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { printTickets } from "../output.ts";
import { recordOp } from "../records.ts";

export default defineCommand({
  name: "list",
  help: [
    "radar list [--status s,s] [--repo R] [--stream S|general] [--parent <epic>] [--branch <glob>] [--all]",
    "radar list <records> [--<filter> …]   any other kind of record (beliefs, notes, rules…), as radar get <records>",
  ],
  context: { proc: "cli" },
  run: (c, a) => {
    const kind = a.pos[0];
    if (kind && !["ticket", "tickets"].includes(kind)) {
      try {
        resource(kind);
      } catch (e) {
        throw new UsageError(`radar list lists tickets, or another kind of record: ${(e as Error).message}`);
      }
      return recordOp(c, "get", { ...a, pos: [kind] });
    }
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
