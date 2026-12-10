// `radar role show <name>`: one role: what it's for, what it may do (tools, MCP servers, services), its skills, models and prompt.
import { roleInfo } from "../../../roles/edit.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { ROLE_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "role show",
  help: "radar role show <name>         one role: what it's for, what it may do (tools, MCP servers, services), its skills, models and prompt",
  context: ROLE_CONTEXT,
  run: (c, a) => {
    const r = roleInfo(c.home, need(a.pos[0], "a role"));
    const routes = c.cfg.routes?.[r.name] ?? c.cfg.routes?.["*"];
    return out(
      [
        `${r.name} (${r.kind}${r.builtIn ? (r.layer === "app" ? ", built in" : ", your copy of a built-in role") : ", yours"})`,
        `  ${r.description || `(no description: the lead can't tell what it's for; radar role set ${r.name} --description …)`}`,
        `  Tools: ${r.tools.join(", ") || "none"}${r.readOnly ? " (read-only)" : ""} · tier ${r.tier} · budget ${r.budget} tokens`,
        `  Commits its work: ${r.commits ? "yes" : "no (what it leaves is discarded)"} · MCP servers: ${r.mcp.join(", ") || "none of its own"} · services: ${r.services.join(", ") || "none of its own"}`,
        `  Skills: ${r.skills.join(", ") || "none"} · rule domains: ${r.domains.join(", ") || "none"}`,
        `  Models: ${routes?.length ? routes.join(" → ") : "the harness default"}${c.cfg.routes?.[r.name] ? "" : " (the * list)"}   radar models route ${r.name} …`,
        `  File: ${r.path}`,
        "",
        r.body,
      ].join("\n"),
    );
  },
});
