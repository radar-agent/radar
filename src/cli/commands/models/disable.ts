// `radar models disable <target> [--effort e]`: switch it off (models/enable.ts).
import { defineCommand } from "../../command.ts";
import { switchTarget } from "./enable.ts";
import { MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models disable",
  context: MODELS_CONTEXT,
  run: (c, a) => switchTarget(c, a, false),
});
