// `radar models unchecked <connection>`: no longer marked checked (models/checked.ts).
import { defineCommand } from "../../command.ts";
import { markChecked } from "./checked.ts";
import { MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models unchecked",
  context: MODELS_CONTEXT,
  run: (c, a) => markChecked(c, a, false),
});
