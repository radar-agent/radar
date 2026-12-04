// `radar identity`: who Radar is (src/identity/identity.ts). On its own it shows the identity files; its verbs are in
// identity/.
import { defineCommand } from "../command.ts";
import { showIdentityFiles } from "./identity/show.ts";

export default defineCommand({
  name: "identity",
  help: 'radar identity [show [soul|persona|stance]] | set <name> --text "…" | --file f | history | restore <#> | gaps',
  context: { proc: "cli", console: "info" },
  // `radar identity <anything else> [name]` has always shown them (that one, if named).
  run: (c, a) => showIdentityFiles(c, a.pos[1]),
});
