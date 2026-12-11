// `radar skill new <name> --description "…" --body "…"`: a skill of yours, for roles to list (`radar role set --skills`).
import { SkillError, writeSkill } from "../../../context/skills.ts";
import { flag, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { SKILL_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "skill new",
  help: `radar skill new <name> --description "…" --body "…"   a skill of yours: how to do one part of a job well; its
                               description says what it covers and when to load it (give it to roles: radar role set <role> --skills …)`,
  context: SKILL_CONTEXT,
  run: (c, a) => {
    try {
      const s = writeSkill(
        c.db,
        c.home,
        c.actor,
        need(a.pos[0], "a name for the skill"),
        { description: flag(a, "description"), body: flag(a, "body") },
        { create: true },
      );
      return out(`Wrote ${s.name} (${s.path}). Give it to a role: radar role set <role> --skills <its skills>,${s.name}`);
    } catch (e) {
      if (e instanceof SkillError) throw new UsageError(e.message);
      throw e;
    }
  },
});
