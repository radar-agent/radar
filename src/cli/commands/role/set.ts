// `radar role set <name> --<field> <value>…`: change a role (tools and read-only: the person's only).
import { setRole } from "../../../roles/edit.ts";
import { need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { patchOf, ROLE_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "role set",
  help: `radar role set <name> [--description|--use-for|--prompt|--tier|--skills|--domains|--budget|--kind worker|system …]
                               [--tools read,write,… --read-only true|false]   change one (tools and read-only: yours only)`,
  context: ROLE_CONTEXT,
  run: (c, a) => {
    const p = patchOf(a);
    if (!Object.keys(p).length)
      throw new UsageError(
        "radar role set <name> --description|--use-for|--prompt|--tier|--skills|--domains|--budget|--kind|--tools|--read-only …",
      );
    const r = setRole(c.db, c.home, c.actor, need(a.pos[0], "a role"), p);
    return out(`${r.name} changed (${Object.keys(p).join(", ")}). Undo: radar role history ${r.name}, then radar role restore <change>.`);
  },
});
