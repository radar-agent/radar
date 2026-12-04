// `radar secret`: the person's credentials, in the vault (src/secrets/vault.ts). On its own it lists them; its verbs are
// in secret/.
import { UsageError } from "../args.ts";
import { defineCommand, runIn } from "../command.ts";
import list from "./secret/list.ts";
import { SECRET_CONTEXT } from "./secret/shared.ts";

export default defineCommand({
  name: "secret",
  aliases: ["secrets"],
  context: SECRET_CONTEXT,
  run: (c, a) => {
    if (!a.pos[0]) return runIn(list, c, a);
    throw new UsageError(`radar secret ${a.pos[0]}? `, "secrets");
  },
});
