// `radar forge remove <host> [--user U]`: forget a git host (its token stays in the vault).
import { removeForge } from "../../../forge/manage.ts";
import { flag } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { FORGE_CONTEXT, forgeErrors, hostArg } from "./shared.ts";

export default defineCommand({
  name: "forge remove",
  help: "radar forge remove <host> [--user U]\n                                     forget it (its token stays in the vault: radar secret rm NAME)",
  context: FORGE_CONTEXT,
  run: (c, a) =>
    forgeErrors(() => {
      const host = hostArg(a.pos[0]);
      removeForge(c, host, flag(a, "user"));
      return out(`${host} removed. Its repos' branches still push; their PRs aren't followed until it's connected again.`);
    }),
});
