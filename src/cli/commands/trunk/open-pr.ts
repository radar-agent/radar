// `radar trunk open-pr <trunk> [--title …] [--body …]`: the trunk's one PR into the base, found or opened.
import { forgeFor } from "../../../forge/router.ts";
import { openTrunkPr } from "../../../pool/trunk.ts";
import { bool, flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trunk open-pr",
  help: "radar trunk open-pr <trunk> [--title …] [--body …]        the trunk's one PR into the base: found or opened, followed",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const repo = flag(a, "repo");
    const r = openTrunkPr(c, forgeFor(c), need(a.pos[0], "the trunk"), {
      ...(repo ? { repo } : {}),
      ...(flag(a, "title") ? { title: flag(a, "title") as string } : {}),
      ...(flag(a, "body") ? { body: flag(a, "body") as string } : {}),
      draft: bool(a, "draft"),
    });
    return out(`${r.created ? "Opened" : "Already open:"} ${r.url}. Radar follows it like its own.`);
  },
});
