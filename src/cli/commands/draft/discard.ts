// `radar draft discard <id>`: drop a draft (src/voices/drafts.ts).
import { discardDraft } from "../../../voices/drafts.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "draft discard",
  context: { proc: "cli", console: "info" },
  run: (c, a) => out(`${discardDraft({ ...c }, need(a.pos[0], "draft id")).id} discarded`),
});
