// `radar voice show <name> [--brief "…"]`: what the writer sees.
import { voiceBlock } from "../../../voices/voices.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "voice show",
  help: 'radar voice show <name> [--brief "…"]      what the writer sees',
  context: { proc: "cli", console: "info" },
  run: (c, a) => out(voiceBlock(c.db, need(a.pos[0], "voice name"), flag(a, "brief") ?? "")),
});
