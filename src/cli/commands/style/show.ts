// `radar style show [<name>]`: where a style's parts are (its tokens, guide and kit), and what uses it.
import { styleFiles } from "../../../styles/styles.ts";
import { StyleError } from "../../../styles/tokens.ts";
import { UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "style show",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = a.pos[0] ?? c.cfg.outputStyle;
    let f: ReturnType<typeof styleFiles>;
    try {
      f = styleFiles(c.home, name);
    } catch (e) {
      if (e instanceof StyleError) throw new UsageError(e.message);
      throw e;
    }
    return out(
      [
        `${name}${name === c.cfg.outputStyle ? " (what Radar makes wears it)" : ""}${name === c.cfg.uiStyle ? " (the web UI wears it)" : ""}`,
        `tokens  ${f.tokens}   (as CSS: radar style css ${name})`,
        `guide   ${f.guide ?? `none (write one: ${f.dir ?? `a folder ${name}/ beside the tokens`}/guide.md)`}`,
        `kit     ${f.kit.length ? f.kit.join("\n        ") : "none (files to paste into a page as they are go in its kit/)"}`,
      ].join("\n"),
    );
  },
});
