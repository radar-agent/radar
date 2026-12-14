// `radar role list [--all]`: the roles the lead gives tickets, with what each is for (--all: Radar's own too).
import { listRoleInfo } from "../../../roles/edit.ts";
import { bool } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { ROLE_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "role list",
  help: "radar role list [--all]        the roles the lead gives tickets, with what each is for (--all: Radar's own too)",
  context: ROLE_CONTEXT,
  run: (c, a) => {
    const all = listRoleInfo(c.home).filter((r) => bool(a, "all") || r.kind === "worker");
    return out(
      all
        .map(
          (r) =>
            `${r.name.padEnd(15)} ${r.kind === "system" ? "(Radar's own) " : ""}${r.description}${r.layer === "app" || r.layer === "module" ? "" : r.layer === "plugin" ? "  [from a plugin]" : r.builtIn ? "  [yours, over the built-in]" : "  [yours]"}`,
        )
        .join("\n"),
    );
  },
});
