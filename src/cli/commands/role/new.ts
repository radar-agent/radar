// `radar role new <name> --description "…" …`: a role of your own.
import { createRole } from "../../../roles/edit.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { patchOf, ROLE_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "role new",
  aliases: ["role create"],
  help: `radar role new <name> --description "…" [--from <role>] [--prompt "…"] [--tier frontier|small]
                               [--skills a,b] [--domains a,b] [--budget N]   a role of your own; its description says what
                               it's for, what it's best at and its limits (read-only research tools unless --from copies
                               another's, or you set --tools)`,
  context: ROLE_CONTEXT,
  run: (c, a) => {
    const r = createRole(c.db, c.home, c.actor, need(a.pos[0], "a name for the role"), {
      ...patchOf(a),
      ...(flag(a, "from") ? { from: flag(a, "from") as string } : {}),
    });
    return out(
      `Created ${r.name}: ${r.tools.join(", ")}${r.readOnly ? " (read-only)" : ""}. The lead can give it tickets (--role ${r.name}); its models: radar models route ${r.name} …`,
    );
  },
});
