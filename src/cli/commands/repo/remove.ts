// `radar repo remove <name>`: forget a repo; its clone stays, its slots go to trash.
import { perform, type Record_ } from "../../../resources/registry.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "repo remove",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = a.pos[0];
    const v = perform(c, "repo", "delete", { id: need(name, "repo name") }) as Record_;
    return out(
      `removed ${name}; your clone and its branches are untouched${(v.trashed as string[]).length ? `; ${(v.trashed as string[]).length} slot(s) in trash (radar trash empty)` : ""}`,
    );
  },
});
