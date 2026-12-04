// `radar repo list`: every repo Radar works in.
import { perform, type Record_, resource } from "../../../resources/registry.ts";
import { defineCommand } from "../../command.ts";
import { printTable } from "../../output.ts";

export default defineCommand({
  name: "repo list",
  help: "radar repo list | show <name> | set <name> --<field> <value>... | remove <name>",
  context: { proc: "cli", console: "info" },
  run: (c) => {
    printTable(resource("repo"), perform(c, "repo", "list") as Record_[]);
    return 0;
  },
});
