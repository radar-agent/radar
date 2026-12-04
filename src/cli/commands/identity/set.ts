// `radar identity set <name> --text "…" | --file f`: replace one identity file.
import { IDENTITY, type IdentityFile, setIdentity } from "../../../identity/identity.ts";
import { flag, need, readInput } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "identity set",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const which = need(a.pos[0], `which file (${IDENTITY.join(", ")})`) as IdentityFile;
    const text = flag(a, "file") ? readInput(flag(a, "file") as string) : need(flag(a, "text"), "--text or --file");
    const r = setIdentity(c.db, c.home, c.actor, which, text);
    return out(`${which}.md updated (undo: radar identity restore ${r.event})`);
  },
});
