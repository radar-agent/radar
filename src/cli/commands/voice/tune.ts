// `radar voice tune <name> --before f --after f [--accept]`: learn from an edit you made to a draft.
import { resource } from "../../../resources/registry.ts";
import { tuneVoice } from "../../../voices/voices.ts";
import { bool, flag, need, readInput } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "voice tune",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const n = need(a.pos[0], "voice name");
    const r = tuneVoice(c, n, readInput(need(flag(a, "before"), "--before file")), readInput(need(flag(a, "after"), "--after file")), {
      accept: bool(a, "accept"),
    });
    if (!r.edit) return out("before and after are the same: nothing to learn");
    return out(
      [
        `recorded edit ${r.edit.id}; your version is now one of ${n}'s examples`,
        ...r.rules.map((id) => `  rule ${id}: ${resource("rule").get(c, id)?.statement} (${resource("rule").get(c, id)?.status})`),
      ].join("\n"),
    );
  },
});
