// `radar voice learn <name> <file>...`: a voice from what you wrote (a .jsonl message export: only what a person typed).
import { resource } from "../../../resources/registry.ts";
import { humanMessage, learnVoice } from "../../../voices/voices.ts";
import { bool, need, readInput, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { printRecord } from "../../output.ts";

export default defineCommand({
  name: "voice learn",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const [name, ...more] = a.pos;
    const n = need(name, "voice name");
    if (!more.length) throw new UsageError("radar voice learn <name> <file>...");
    const texts = more.map((f) => {
      const t = readInput(f);
      // JSON lines of {text}: a message export. Only what a person typed: drop agent summaries and injected blocks.
      return f.endsWith(".jsonl")
        ? t
            .split("\n")
            .filter(Boolean)
            .map((l) => (JSON.parse(l) as { text?: string }).text ?? "")
            .filter(humanMessage)
            .join("\n\n")
        : t;
    });
    const v = learnVoice(c, n, texts, { card: !bool(a, "no-card") });
    printRecord(resource("voice"), { name: v.name, card: v.card, examples: v.examples.length, stats: v.stats });
    return 0;
  },
});
