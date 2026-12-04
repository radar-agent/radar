// `radar style css <name>`: a style's tokens as CSS.
import { loadTokens, toCss } from "../../../styles/tokens.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "style css",
  context: { proc: "cli", console: "info" },
  run: (c, a) => out(toCss(loadTokens(c.home, need(a.pos[0], "style name")))),
});
