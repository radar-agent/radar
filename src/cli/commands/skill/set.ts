// `radar skill set <name> [--description "…"] [--body "…" | --append-body "…"]`: change a skill (a built-in one gets your copy).
import { SkillError, writeSkill } from "../../../context/skills.ts";
import { flag, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { SKILL_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "skill set",
  text: { flags: ["append-body"] },
  help: `radar skill set <name> [--description "…"] [--body "…" | --append-body "…"]   change a skill (a built-in one gets
                               your copy, which overrides it)`,
  context: SKILL_CONTEXT,
  run: (c, a) => {
    const p = { description: flag(a, "description"), body: flag(a, "body"), append: flag(a, "append-body") };
    if (p.description === undefined && p.body === undefined && p.append === undefined)
      throw new UsageError('radar skill set <name> --description "…" | --body "…" | --append-body "…"');
    try {
      const s = writeSkill(c.db, c.home, c.actor, need(a.pos[0], "a skill"), p, { create: false });
      return out(`${s.name} changed (${s.path}).`);
    } catch (e) {
      if (e instanceof SkillError) throw new UsageError(e.message);
      throw e;
    }
  },
});
