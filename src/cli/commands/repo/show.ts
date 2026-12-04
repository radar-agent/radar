// `radar repo show <name>`: one repo's fields.
import { perform, type Record_, resource } from "../../../resources/registry.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { printRecord } from "../../output.ts";

export default defineCommand({
  name: "repo show",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    printRecord(resource("repo"), perform(c, "repo", "get", { id: need(a.pos[0], "repo name") }) as Record_);
    return 0;
  },
});
