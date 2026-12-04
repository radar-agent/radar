// `radar skill stats [--since 7d] [--json]`: how often each skill was loaded, against how often the roles that have
// it started: a skill that's rarely loaded is either not needed or not described well enough to be found.
import { skillStats } from "../../../context/skills.ts";
import { local } from "../../../lib/time.ts";
import { listRoles, loadRole } from "../../../roles/roles.ts";
import { bool, flag, sinceFlag } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { SKILL_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "skill stats",
  help: "radar skill stats [--since 7d] [--json]    how often each skill was loaded, by role, against how often each role started",
  context: SKILL_CONTEXT,
  run: (c, a) => {
    const rolesOf: Record<string, string[]> = {};
    for (const r of listRoles(c.home)) {
      try {
        rolesOf[r] = loadRole(c.home, r).skills;
      } catch {}
    }
    const stats = skillStats(c.db, c.home, sinceFlag(flag(a, "since") ?? "7d"), rolesOf);
    if (bool(a, "json")) return out(JSON.stringify(stats, null, 2));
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
      ].join("\n"),
    );
  },
});
