// `radar claim <id>`: claim a ticket yourself and get a checkout for it.

import { lease } from "../../pool/pool.ts";
import { finish } from "../../tasks/finish.ts";
import { claim, mustGet } from "../../tasks/tickets.ts";
import { need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { poolCtx } from "../context.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "claim",
  help: "radar claim <id>              claim it yourself and get a checkout (prints its path)",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = need(a.pos[0], "ticket id");
    const t = mustGet(c.db, id);
    const { epoch } = claim(c.db, c.actor, id, c.actor, 8 * 3600_000);
    if (!t.repo) return out(`claimed ${id} (epoch ${epoch}); no repo, so no checkout`);
    try {
      const s = lease(poolCtx(c), id);
      return out(`claimed ${id}; your checkout: ${s.path}\nwhen finished: radar done ${id} --handoff "..."`);
    } catch (e) {
      finish(c, c.actor, id, epoch, "todo");
      throw e;
    }
  },
});
