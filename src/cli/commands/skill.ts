// `radar skill <name>`: one skill's instructions, for the agent about to do what it covers; the load is recorded
// (src/context/skills.ts), so `radar skill stats` can say how often each is used. Its verbs are in skill/.
import { loadSkill, SkillError } from "../../context/skills.ts";
import { UsageError } from "../args.ts";
import { defineCommand, runIn } from "../command.ts";
import { actorOf } from "../context.ts";
import { out } from "../output.ts";
import list from "./skill/list.ts";
import { SKILL_CONTEXT } from "./skill/shared.ts";

export default defineCommand({
  name: "skill",
  aliases: ["skills"],
  help: "radar skill <name>             load a skill: how to do one part of the job well (your prompt lists yours); radar skill list, radar skill stats",
  context: SKILL_CONTEXT,
  run: (c, a) => {
    const name = a.pos[0];
    if (!name) return runIn(list, c, a);
    if (a.pos.length > 1) throw new UsageError("radar skill <name>");
    try {
      const s = loadSkill(c.db, c.home, name, {
        actor: actorOf(process.env),
        role: process.env.RADAR_ROLE || null,
        ticket: process.env.RADAR_TICKET || null,
      });
      const more = s.files.length ? `\n\n(Beside it in its folder, to read when it says: ${s.files.join(", ")}.)` : "";
      return out(`# Skill: ${s.name}\n${s.description}\n\n${s.body}${more}`);
    } catch (e) {
      if (e instanceof SkillError) throw new UsageError(e.message);
      throw e;
    }
  },
});
