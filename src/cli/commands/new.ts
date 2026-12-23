// `radar new "<title>"`: file a ticket (the ticket resource's create, src/resources/).

import { readFileSync } from "node:fs";
import { Type } from "typebox";
import { SKILL_LABEL } from "../../context/compile.ts";
import { listSkills } from "../../context/skills.ts";
import { internalIds } from "../../forge/outbound.ts";
import { fieldsOf, perform, type Record_, resource } from "../../resources/registry.ts";
import { parseStory, type Story, setStory } from "../../tasks/story.ts";
import { bool, flag, flags, need, pickFlags, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";
import { NEW_TICKET_OPTIONS } from "../ticket-options.ts";

const PARAMS = {
  title: Type.String(),
  brief: Type.Optional(Type.String({ description: "What to do and why, for whoever picks it up." })),
  story: Type.Optional(
    Type.String({
      description:
        "Its story for people, as markdown: a summary, then ## Why, ## Context, ## Scope, ## Approach, ## Root cause, ## Risk (radar story).",
    }),
  ),
  repo: Type.Optional(Type.String({ description: "The repository it's in, by Radar's name for it." })),
  type: Type.Optional(Type.Union(["task", "bug", "epic", "chore"].map((k) => Type.Literal(k)))),
  priority: Type.Optional(Type.Integer({ minimum: 0, maximum: 4, description: "0 is most urgent." })),
  accept: Type.Optional(Type.Array(Type.String({ description: "One acceptance criterion." }))),
  blocked_by: Type.Optional(Type.Array(Type.String({ description: "A ticket it waits on." }))),
  parent: Type.Optional(Type.String({ description: "Its parent ticket." })),
  backlog: Type.Optional(Type.Boolean({ description: "Park it in the backlog; give why." })),
  why: Type.Optional(Type.String({ description: "With backlog: what it waits on." })),
  skills: Type.Optional(Type.Array(Type.String({ description: "A skill the work needs (radar skill list), such as a plugin's." }))),
};

export default defineCommand({
  name: "new",
  // Getters, here and `tool`: the modules' options (NEW_TICKET_OPTIONS) are known only once they're loaded.
  get text() {
    return { pos: 0, flags: ["accept", "story", ...NEW_TICKET_OPTIONS.list().flatMap((o) => o.text ?? [])] };
  },
  help: [
    `radar new "<title>" [--repo R] [--priority 0-4] [--type task|bug|epic|chore] [--brief "..."]
          [--story "<markdown>"] [--label a,b] [--accept "..."]... [--blocked-by id,id] [--parent id] [--discovered-from id]
          [--backlog --why "…"] [--context file.md]
                              file a new ticket (a task for an agent): it goes in todo and starts once its blockers
                              are done; --backlog parks it, saying
                              what it waits on (the lead must give --why)`,
    'radar new … [--risk full] [--effort high|xhigh --why "…"]   risk and effort (full risk: high effort at least; never max)',
    "radar new … [--base <trunk>] [--land local|pr]   work from a local trunk and land back on it: never pushed, no PR (radar land)",
    "radar new … --stream <name>   put a ticket in a stream by hand",
    "radar new … --skills a,b   skills the work needs (skill:<name> labels): its run gets them on top of its role's, and starts where they can run (radar skill list)",
    "radar new … --<field> <value>   a field a module adds to tickets (radar schema ticket lists them)",
    "radar new … [--role <role>] [--model <configuration>] [--assignee <who>]   who works it: a role other than its stage's, a configuration to run it on (radar models brief), a person or agent it's assigned to",
  ],
  get tool() {
    const extra = Object.fromEntries(
      NEW_TICKET_OPTIONS.list().flatMap((o) => Object.entries(o.flags).map(([k, v]) => [k.replace(/-/g, "_"), Type.Optional(v)])),
    );
    return {
      doc: "File a ticket. From a worker it's a proposal its lead (today, Radar) queues or not.",
      pos: ["title"],
      params: Type.Object({ ...PARAMS, ...extra }),
    };
  },
  context: { proc: "cli" },
  run: async (c, a) => {
    const skills = flags(a, "skills")
      .flatMap((s) => s.split(","))
      .map((s) => s.trim())
      .filter(Boolean);
    if (skills.length) {
      const known = new Set(listSkills(c.home).map((s) => s.name));
      const unknown = skills.filter((s) => !known.has(s));
      if (unknown.length) throw new UsageError(`no skill ${unknown.join(", ")} (radar skill list)`);
    }
    let story: Story | null = null;
    if (flag(a, "story")) {
      try {
        story = parseStory(flag(a, "story") as string);
      } catch (e) {
        throw new UsageError((e as Error).message);
      }
      const ids = internalIds(Object.values(story).join("\n"));
      if (ids.length)
        throw new UsageError(
          `--story names Radar's ids (${ids.join(", ")}): it goes out to the team's tracker, so say what each is instead`,
        );
    }
    const labels = [...flags(a, "label"), ...skills.map((s) => `${SKILL_LABEL}${s}`)];
    const input: Record_ = {
      title: need(a.pos.join(" "), "title"),
      ...pickFlags(a, [
        "type",
        "priority",
        "repo",
        "base",
        "land",
        "stream",
        "model",
        "role",
        "brief",
        "assignee",
        "parent",
        "risk",
        "effort",
        // What modules add to a ticket (radar schema ticket): the fit module's --kind, --facets and --size.
        ...Object.keys(fieldsOf(resource("ticket"))).filter((k) => !(k in resource("ticket").fields)),
      ]),
      // --why says why the effort was raised, or (with --backlog) why it waits in backlog: the lead must give that one.
      ...(flag(a, "why") && (a.flags.has("effort") || !bool(a, "backlog")) ? { effort_why: flag(a, "why") } : {}),
      ...(bool(a, "backlog") ? { status: "backlog", ...(flag(a, "why") ? { backlog_why: flag(a, "why") } : {}) } : {}),
      ...(a.flags.get("accept")
        ? { acceptance: JSON.stringify((a.flags.get("accept") ?? []).map((text) => ({ text, done: false }))) }
        : {}),
      ...(labels.length ? { labels: labels.join(",") } : {}),
      ...(flags(a, "blocked-by").length ? { blocked_by: flags(a, "blocked-by").join(",") } : {}),
      ...((flag(a, "discovered-from") ?? process.env.RADAR_TICKET)
        ? { discovered_from: flag(a, "discovered-from") ?? process.env.RADAR_TICKET }
        : {}),
      ...(flag(a, "context") ? { context: readFileSync(flag(a, "context") as string, "utf8") } : {}),
    };
    const options = NEW_TICKET_OPTIONS.list();
    for (const o of options) o.check?.(c, a, input);
    const t = perform(c, "ticket", "create", { input }) as Record_;
    if (story) setStory(c.db, c.actor, String(t.id), story);
    c.log.info("ticket.new", `${t.id} ${t.title}`, { task: String(t.id) });
    out(String(t.id));
    // What the modules did with it goes to stderr: stdout stays the id alone, for scripts.
    for (const o of options) {
      try {
        for (const line of await o.filed(c, t, a)) process.stderr.write(`${line}\n`);
      } catch (e) {
        process.stderr.write(`${t.id} is filed, but: ${(e as Error).message}\n`);
      }
    }
    return 0;
  },
});
