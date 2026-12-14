// `radar skill list`: every skill, where it came from, and when to load it.
import { skillOrigins } from "../../../context/skills.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { SKILL_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "skill list",
  help: "radar skill list               every skill, where it came from (built-in, yours, made by Radar, added with a plugin), and when to load it",
  context: SKILL_CONTEXT,
  run: (c) => {
    const all = skillOrigins(c.db, c.home);
    if (!all.length) return out("No skills.");
    const w = Math.max(...all.map((s) => s.name.length));
    const o = Math.max(...all.map((s) => s.origin.length));
    return out(all.map((s) => `${s.name.padEnd(w)}  ${s.origin.padEnd(o)}  ${s.description}`).join("\n"));
  },
});
