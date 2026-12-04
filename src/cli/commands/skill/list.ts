// `radar skill list`: every skill, and when to load it.
import { listSkills } from "../../../context/skills.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { SKILL_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "skill list",
  help: "radar skill list               every skill, and when to load it",
  context: SKILL_CONTEXT,
  run: (c) => {
    const all = listSkills(c.home);
    if (!all.length) return out("No skills.");
    const w = Math.max(...all.map((s) => s.name.length));
    return out(all.map((s) => `${s.name.padEnd(w)}  ${s.description}`).join("\n"));
  },
});
