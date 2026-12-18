// `radar skill stats [--since 7d] [--json]`: how often each skill was loaded, against how often the roles that have
// it started; and what agents looked for with `radar find` and didn't find, which is what to write a skill or a
// clearer help line for.
import { roleSkills } from "../../../context/compile.ts";
import { skillStats } from "../../../context/skills.ts";
import { searches } from "../../../data/queries/skills.ts";
import { local } from "../../../lib/time.ts";
import { listRoles, loadRole } from "../../../roles/roles.ts";
import { bool, flag, sinceFlag } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { SKILL_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "skill stats",
  help: "radar skill stats [--since 7d] [--json]    how often each skill was loaded, by role, against how often each role started; what radar find didn't find",
  context: SKILL_CONTEXT,
  run: (c, a) => {
    const rolesOf: Record<string, string[]> = {};
    for (const r of listRoles(c.home)) {
      try {
        rolesOf[r] = roleSkills(c.home, loadRole(c.home, r)).map((s) => s.name);
      } catch {}
    }
    const since = sinceFlag(flag(a, "since") ?? "7d");
    const stats = skillStats(c.db, c.home, since, rolesOf);
    if (bool(a, "json")) return out(JSON.stringify(stats, null, 2));
    const missed = searches(c.db, since).filter((s) => !s.found);
    const w = Math.max(5, ...stats.map((s) => s.skill.length));
    return out(
      [
        `${"skill".padEnd(w)}  loads  agents  last                 by role (loads / starts)`,
        ...stats.map(
          (s) =>
            `${s.skill.padEnd(w)}  ${String(s.loads).padStart(5)}  ${String(s.agents).padStart(6)}  ${(s.last ? local(s.last) : "never").padEnd(19)}  ${
              s.roles.map((r) => `${r.role} ${r.loads}/${r.starts}`).join(", ") || "no role has it"
            }`,
        ),
        ...(missed.length
          ? [
              "",
              "Looked for with radar find and not found (a skill to write, or a help line to make clearer):",
              ...missed.map((m) => `  "${m.query}"  ${m.times}×${m.roles ? `  by ${m.roles}` : ""}  last ${local(m.last)}`),
            ]
          : []),
      ].join("\n"),
    );
  },
});
