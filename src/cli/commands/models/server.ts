// `radar models server`: a model server of your own, for pi (src/harness/offers.ts). Its verbs are in server/.
import { UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models server",
  text: { flags: ["name"] },
  help: 'radar models server probe <url> | add <id> --url <url> --model <id>[:context]... [--name "…"] | remove <id>',
  context: MODELS_CONTEXT,
  run: () => {
    throw new UsageError("radar models server add|probe|remove");
  },
});
