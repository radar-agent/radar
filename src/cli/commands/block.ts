// `radar block <id> --by <id>`: <id> waits until each --by is done.
import { blockersOf, relate } from "../../tasks/tickets.ts";
import { flags, need, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "block",
  help: "radar block <id> --by <id>    <id> waits until --by is done   (radar unblock: same flags)",
  context: { proc: "cli" },
  run: (c, a) => {
    const id = need(a.pos[0], "ticket id");
    for (const by of flags(a, "by")) relate(c.db, c.actor, by, id, "blocks");
    if (!flags(a, "by").length) throw new UsageError("--by <id> is required");
    const b = blockersOf(c.db, id);
    return out(b.length ? `${id} waits on ${b.map((x) => x.id).join(", ")}` : `${id} isn't blocked`);
  },
});
