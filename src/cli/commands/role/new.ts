// `radar role new <name> --description "…" …`: a role of your own.
import { createRole } from "../../../roles/edit.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { afterChange, patchOf, ROLE_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "role new",
  text: { flags: ["prompt"] },
  aliases: ["role create"],
  help: `radar role new <name> --description "…" [--from <role>] [--prompt "…" | --script "<commands>" [--exits 2=handed-on]] [--tier frontier|small]
                               [--skills a,b] [--domains a,b] [--budget N] [--models "<configuration> …"]
                               [--tools read,write,… --read-only true|false --commits true|false --mcp a,b --services a,b
                               --plugins a,b --why "…"]   a role of your own; its description says what it's for, what it's best
                               at and its limits (read-only research tools unless --from copies another's; what widens
                               a role, asked by an agent, waits for the person's yes in their inbox)`,
  context: ROLE_CONTEXT,
  run: (c, a) => {
    const r = createRole(c.db, c.home, c.actor, need(a.pos[0], "a name for the role"), {
      ...patchOf(a),
      ...(flag(a, "from") ? { from: flag(a, "from") as string } : {}),
    });
    return out(
      [
        `Created ${r.name}: ${r.script ? `a script of ${r.script.length} command${r.script.length === 1 ? "" : "s"}, with ` : ""}${r.tools.join(", ")}${r.readOnly ? " (read-only)" : ""}. The lead can give it tickets (--role ${r.name}).`,
        ...afterChange(c, a, r),
        ...(a.flags.has("models") || r.script ? [] : [`Its models: radar models route ${r.name} … (until then, the * list)`]),
      ].join("\n"),
    );
  },
});
