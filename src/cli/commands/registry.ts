// `radar registry`: package registries that need credentials. On its own it lists them; its verbs are in registry/.
import { normalHost } from "../../pool/registries.ts";
import { need, UsageError } from "../args.ts";
import { defineCommand, runIn } from "../command.ts";
import list from "./registry/list.ts";

export default defineCommand({
  name: "registry",
  context: { proc: "registry", console: "off" },
  run: (c, a) => {
    if (!a.pos[0]) return runIn(list, c, a);
    normalHost(need(a.pos[1], "registry host, e.g. npm.pkg.github.com"));
    throw new UsageError('radar registry add <host> --secret NAME | --token-command "…" | --token-env VAR, list, remove <host>');
  },
});
