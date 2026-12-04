// `radar settings [words…] [--all] [--repo R]`: the settings, each explained, with how to change it (src/settings/).
import { getRepo } from "../../pool/repos.ts";
import { bool, flag } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "settings",
  help: `radar settings [words…] [--all] [--repo R]   the everyday settings with their values and how to change each; --all
                              adds the advanced ones; --repo a repo's; words find the one that does what you want
                              (radar settings open prs as drafts)`,
  context: { proc: "cli", console: "info" },
  run: async (c, a) => {
    const { printSettings } = await import("../../settings/show.ts");
    return out(
      printSettings({
        words: a.pos,
        all: bool(a, "all"),
        cfg: c.cfg,
        ...(flag(a, "repo") ? { repo: getRepo(c.db, flag(a, "repo") as string) } : {}),
      }),
    );
  },
});
