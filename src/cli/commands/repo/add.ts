// `radar repo add <path>`: a repo for Radar to work in, with its checkout pool.
import { perform, type Record_, resource } from "../../../resources/registry.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { printRecord } from "../../output.ts";
import { repoInput } from "./shared.ts";

export default defineCommand({
  name: "repo add",
  help: `radar repo add <path> [--name N] [--pool 2] [--base main] [--install "pnpm install --frozen-lockfile"] [--no-fetch]
          [--push-remote origin --push-on review|done] [--fetch-remote upstream] [--branch-prefix radar/]`,
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    printRecord(
      resource("repo"),
      perform(c, "repo", "create", { input: { ...repoInput(a), path: need(a.pos[0], "repo path") } }) as Record_,
    );
    return 0;
  },
});
