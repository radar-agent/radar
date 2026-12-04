// `radar models reset <target> [--effort e]`: back to the default switch (hosted catalogs: off until picked).
import { defineCommand } from "../../command.ts";
import { switchTarget } from "./enable.ts";
import { MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models reset",
  help: "radar models reset <target> [--effort e]   back to the default switch (hosted catalogs: off until picked)",
  context: MODELS_CONTEXT,
  run: (c, a) => switchTarget(c, a, null),
});
