// `radar find "<what you want to do>"`: the commands, skills, settings and module-added things (a workflow's node
// types) that fit a request, best first, each with the command that uses it (src/context/find.ts). Made with the
// command list it searches, which lists it (commands/index.ts), so neither imports the other. Each search is recorded
// (`capability_searched`), so `radar skill stats` can show what agents looked for and didn't find.
import { type Findable, moduleFindables, rank } from "../../context/find.ts";
import { listSkills } from "../../context/skills.ts";
import { event } from "../../data/db.ts";
import type { Home } from "../../lib/home.ts";
import { SETTINGS } from "../../settings/catalog.ts";
import { bool, UsageError } from "../args.ts";
import { type Command, defineCommand } from "../command.ts";
import { out } from "../output.ts";

/** One entry per line of `radar help`: the command as it's typed, and what it does. */
function commandFindables(all: readonly Command[]): Findable[] {
  return all.flatMap((c) => {
    if (c.hidden || !c.help) return [];
    // An entry given as lines: one that starts indented carries on the entry above it.
    const entries: string[] = [];
    for (const h of Array.isArray(c.help) ? c.help : [c.help])
      if (/^\s/.test(h) && entries.length) entries[entries.length - 1] += `\n${h}`;
      else entries.push(h);
    return entries.map((h) => {
      // A help entry's first line is the command, then two or more spaces and what it does; lines after it indented
      // under the command carry on the command, and those indented to the description column carry on that.
      const [head = "", ...rest] = h.split("\n");
      const at = head.search(/\s{2,}/);
      const use = [at < 0 ? head : head.slice(0, at)];
      const what = at < 0 ? [] : [head.slice(at)];
      for (const l of rest) ((l.match(/^ */)?.[0].length ?? 0) < 20 ? use : what).push(l);
      const tidy = (xs: string[]) => xs.join(" ").replace(/\s+/g, " ").trim();
      return { kind: "command", name: c.name, what: tidy(what), use: tidy(use) };
    });
  });
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Everything `radar find` searches. */
export function findables(home: Home, all: readonly Command[]): Findable[] {
  return [
    ...commandFindables(all),
    ...listSkills(home).map((s) => ({ kind: "skill", name: s.name, what: s.description, use: `radar skill ${s.name}` })),
    // A setting's label is prose ("Worker idle minutes"), so it counts as what it's for, not as a name.
    ...SETTINGS.map((s) => ({
      kind: "setting",
      name: s.key,
      what: `${s.label}: ${s.summary} ${s.asks.join(" ")}`,
      use: `radar settings ${s.key}`,
    })),
    ...moduleFindables(home),
  ];
}

export const findCommand = (all: () => readonly Command[]) =>
  defineCommand({
    name: "find",
    help: 'radar find "<what you want to do>" [--all] [--json]   the commands, skills, settings and workflow node types for a job, best first',
    flags: ["all", "json"],
    // The request is words to search with, never a command or a path.
    text: { pos: 0 },
    context: { proc: "cli", console: "warn" },
    run: (c, a) => {
      const query = a.pos.join(" ").trim();
      if (!query) throw new UsageError('radar find "<what you want to do>": say what you want to do, in your own words');
      const found = rank(query, findables(c.home, all()), { limit: bool(a, "all") ? 50 : 8 });
      event(c.db, c.actor, "capability_searched", process.env.RADAR_TICKET || null, {
        query,
        found: found.length,
        top: found.slice(0, 3).map((f) => `${f.kind}:${f.name}`),
        role: process.env.RADAR_ROLE || null,
      });
      if (bool(a, "json")) return out(JSON.stringify(found, null, 2));
      if (!found.length)
        return out(
          `Nothing matches "${query}". Try other words for the job, \`radar help\` for every command, or \`radar skill list\` for the skills.`,
        );
      const w = Math.max(...found.map((f) => f.kind.length));
      return out(
        [
          ...found.map((f) => `${f.kind.padEnd(w)}  ${clip(f.use, 120)}${f.what ? `\n${" ".repeat(w + 2)}${clip(f.what, 160)}` : ""}`),
          "",
          "A skill says how to do that part of the job: load it before you start. `radar help <command>` gives a command's flags.",
        ].join("\n"),
      );
    },
  });
