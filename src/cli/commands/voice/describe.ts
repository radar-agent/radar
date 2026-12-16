// `radar voice describe <name> "<description>"`: a voice from a description (with none, rebuilt from its own).
import { resource } from "../../../resources/registry.ts";
import { describeVoice } from "../../../voices/voices.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { printRecord } from "../../output.ts";

export default defineCommand({
  name: "voice describe",
  text: { pos: 1 },
  help: 'radar voice describe <name> "<description>" | learn <name> <file>... | tune <name> --before f --after f [--accept]',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const [name, ...more] = a.pos;
    const n = need(name, "voice name");
    // No description given: rebuild the card from the voice's own description (e.g. an imported voice file).
    const given = more.join(" ") || flag(a, "description") || resource("voice").get(c, n)?.description;
    const v = describeVoice(c, n, need(given as string | undefined, "description"));
    printRecord(resource("voice"), { name: v.name, card: v.card });
    return 0;
  },
});
