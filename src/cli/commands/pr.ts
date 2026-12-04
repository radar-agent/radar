// `radar pr`: following pull requests, and the only way agents act on GitHub. On its own it lists them; its verbs are
// in pr/.
import { UsageError } from "../args.ts";
import { defineCommand, runIn } from "../command.ts";
import list from "./pr/list.ts";
import { PR_CONTEXT } from "./pr/shared.ts";

export default defineCommand({
  name: "pr",
  context: PR_CONTEXT,
  run: (c, a) => {
    if (!a.pos[0]) return runIn(list, c, a);
    throw new UsageError(`radar pr ${a.pos[0]}? `, "pr");
  },
});
