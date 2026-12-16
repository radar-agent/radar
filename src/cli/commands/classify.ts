// `radar classify "<message>"`: how Radar reads a message: ruling, instruction, suggestion, question
// (src/stance/classify.ts).
import { classify } from "../../stance/classify.ts";
import { need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "classify",
  text: { pos: 0 },
  help: 'radar classify "<message>"       how Radar reads a message: ruling, instruction, suggestion, question',
  context: { proc: "cli", console: "info" },
  run: (_c, a) => {
    const r = classify(need(a.pos.join(" "), "message"));
    return out(
      [`${r.kind}`, ...r.sentences.map((s) => `  ${s.kind.padEnd(11)} ${s.text}${s.cues.length ? `  (${s.cues.join(", ")})` : ""}`)].join(
        "\n",
      ),
    );
  },
});
