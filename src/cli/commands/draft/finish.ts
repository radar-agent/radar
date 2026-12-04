// `radar draft finish <id> [--file f]`: you're done with a draft; your changes teach its voice (src/voices/drafts.ts).
import { finishDraft } from "../../../voices/drafts.ts";
import { flag, need, readInput } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "draft finish",
  help: "radar draft finish <id> [--file f] | discard <id>",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const r = finishDraft({ ...c }, need(a.pos[0], "draft id"), flag(a, "file") ? readInput(flag(a, "file") as string) : undefined);
    return out(
      r.edit
        ? `finished; you changed ${Math.round(r.changed * 100)}% of the words (edit ${r.edit.id}, learned from in the next sleep pass)`
        : "finished; no changes, nothing to learn",
    );
  },
});
