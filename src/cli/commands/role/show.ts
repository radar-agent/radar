// `radar role show <name>`: one role: what it's for, what it may do (tools, MCP servers, services), its skills, models and prompt.
import type { Db } from "../../../data/db.ts";
import type { Home } from "../../../lib/home.ts";
import { point } from "../../../lib/modules.ts";
import { roleInfo } from "../../../roles/edit.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { ROLE_CONTEXT } from "./shared.ts";

/** Lines modules add to a role's page (src/lib/modules.ts): the evals module's record of what's been tried on it. */
export const ROLE_NOTES = point<(c: { db: Db; home: Home }, role: string) => string | null>("role-notes");

export default defineCommand({
  name: "role show",
  help: "radar role show <name>         one role: what it's for, what it may do (tools, MCP servers, services), its skills, models and prompt",
  context: ROLE_CONTEXT,
  run: (c, a) => {
    const r = roleInfo(c.home, need(a.pos[0], "a role"));
    const routes = c.cfg.routes?.[r.name] ?? c.cfg.routes?.["*"];
    return out(
      [
        `${r.name} (${r.kind}${r.layer === "plugin" ? ", from a plugin" : r.builtIn ? (r.layer === "app" ? ", built in" : ", your copy of a built-in role") : ", yours"})`,
        `  ${r.description || `(no description: the lead can't tell what it's for; radar role set ${r.name} --description …)`}`,
        `  Tools: ${r.tools.join(", ") || "none"}${r.readOnly ? " (read-only)" : ""} · tier ${r.tier} · budget ${r.budget} tokens`,
        `  Commits its work: ${r.commits ? "yes" : "no (what it leaves is discarded)"} · MCP servers: ${r.mcp.join(", ") || "none of its own"} · services: ${r.services.join(", ") || "none of its own"}`,
        `  Skills: ${r.skills.join(", ") || "none"}${r.plugins.length ? ` · plugins: ${r.plugins.join(", ")}` : ""} · rule domains: ${r.domains.join(", ") || "none"}`,
        r.script
          ? `  A script: runs its ${r.script.length} command${r.script.length === 1 ? "" : "s"} below instead of an agent, so no model`
          : `  Models: ${routes?.length ? routes.join(" → ") : "the harness default"}${c.cfg.routes?.[r.name] ? "" : " (the * list)"}   radar models route ${r.name} …`,
        `  File: ${r.path}`,
        ...ROLE_NOTES.list()
          .map((f) => f(c, r.name))
          .filter((x): x is string => Boolean(x))
          .map((x) => `  ${x}`),
        "",
        r.body,
      ].join("\n"),
    );
  },
});
