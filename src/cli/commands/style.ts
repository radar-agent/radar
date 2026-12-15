// `radar style [list]`: the styles documents, the web UI and what Radar makes can use (src/styles/); `radar style css
// <name>` and `radar style show [<name>]` are in style/.
import { styleFiles } from "../../styles/styles.ts";
import { listStyles } from "../../styles/tokens.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "style",
  aliases: ["style list", "styles"],
  help: "radar style list | show [<name>] | css [<name>]   the styles; which one what Radar makes wears (outputStyle) and which the web UI wears (uiStyle)",
  context: { proc: "cli", console: "info" },
  run: (c) => {
    const all = listStyles(c.home);
    const w = Math.max(...all.map((s) => s.name.length), 5);
    return out(
      [
        ...all.map((s) => {
          const f = styleFiles(c.home, s.name);
          const has = [f.guide ? "guide" : null, f.kit.length ? `kit (${f.kit.length})` : null].filter(Boolean).join(", ");
          const uses = [s.name === c.cfg.outputStyle ? "what Radar makes" : null, s.name === c.cfg.uiStyle ? "the web UI" : null].filter(
            Boolean,
          );
          return `${s.name.padEnd(w)}  ${(s.layer === "app" ? "built-in" : "yours").padEnd(8)}  ${(has || "tokens only").padEnd(18)}${uses.length ? `  ← ${uses.join(", ")}` : ""}`;
        }),
        "",
        "radar style show <name> says where its parts are. Make one what Radar makes wears: radar patch config config --outputStyle <name>",
      ].join("\n"),
    );
  },
});
