// `radar repo set <name> --<field> <value>…`: change a repo.
import { perform, type Record_, resource } from "../../../resources/registry.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { printRecord } from "../../output.ts";
import { repoInput } from "./shared.ts";

export default defineCommand({
  name: "repo set",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    printRecord(resource("repo"), perform(c, "repo", "patch", { id: need(a.pos[0], "repo name"), input: repoInput(a) }) as Record_);
    return 0;
  },
});
