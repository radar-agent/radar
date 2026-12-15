// `radar style css [<name>]`: a style's tokens as CSS variables; the style what Radar makes wears when no name is given.
import { loadTokens, toCss } from "../../../styles/tokens.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "style css",
  context: { proc: "cli", console: "info" },
  run: (c, a) => out(toCss(loadTokens(c.home, a.pos[0] ?? c.cfg.outputStyle))),
});
