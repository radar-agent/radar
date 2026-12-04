// `radar models brief`: the configurations you may use, with cost, speed and review record (what the lead reads).
import { modelsBrief } from "../../../harness/models-view.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models brief",
  help: "radar models brief               the configurations you may use, with cost, speed and review record (what the lead reads)",
  context: MODELS_CONTEXT,
  run: (c) => out(modelsBrief(c)),
});
