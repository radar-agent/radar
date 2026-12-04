// `radar machine recheck <name> [<repo>]`: try a machine again now for repos whose checkout steps failed there.
import { recheck } from "../../../machines/health.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "machine recheck",
  help: `radar machine recheck <name> [<repo>]
                               try a machine again now for repos whose checkout steps failed there`,
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const [name, repo] = a.pos;
    const n = recheck(c.db, c.actor, need(name, "machine name"), repo);
    return out(
      n
        ? `${name} gets ${repo ?? "that"} work again; its next run there readies a checkout and shows whether it's fixed.`
        : `${name} had no failed checkout steps${repo ? ` for ${repo}` : ""}.`,
    );
  },
});
