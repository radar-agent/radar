// The context compiler: builds an agent's starting context in code, from a role's recipe, within a token budget.
// The system prompt is ordered from most to least stable (identity, stance, role, rules, skills index) so it caches;
// the first message carries the task and what memory has that's relevant to it, retrieved, not loaded wholesale.
//
// What goes in, and why:
//   soul (Radar only)        who Radar is: in charge of the whole operation, answerable to the person
//   stance + role            how every agent works and disagrees, what this job is (short, shared, cached)
//   rules in scope           accepted rules for the role's domains and this task's scopes, narrowest first, with ids so
//                            the agent can cite which it applied; surfaced now because preferences left in history are
//                            followed poorly
//   skills                   their instructions, in full while they're small (SKILL_INLINE_TOKENS); past that, an
//                            index of names and descriptions whose bodies are read on demand (small models rarely
//                            open a file they're only told about)
//   task                     the ticket: brief, acceptance, last handoff, pointer to its context file
//   memory                   the top search hits for the task's words (notes, beliefs, journal, sources)
//   extra                    whatever the caller adds (a voice card and examples for the writer)
// Sections over budget are trimmed, lowest priority first (memory, then skills: to the index, then cut), and every compile reports its
// size so "lean" is a number.

import { existsSync, readFileSync } from "node:fs";
import type { Db } from "../data/db.ts";
import { countParked, lastJobAt, latestDecisions, recentNotes, repoNames, ticketStatusCounts, voiceCard } from "../data/queries/context.ts";
import * as asks from "../data/tables/asks.ts";
import * as deltas from "../data/tables/deltas.ts";
import * as notesTable from "../data/tables/notes.ts";
import * as rules from "../data/tables/rules.ts";
import { gaps } from "../identity/identity.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { frontmatter, listLayered, readLayered } from "../lib/layers.ts";
import { point } from "../lib/modules.ts";
import { getNote, listBeliefs } from "../memory/notes.ts";
import { markApplied, rulesInScope } from "../memory/rules.ts";
import { search } from "../memory/search.ts";
import { loadRole, type Role } from "../roles/roles.ts";
import { styleSection } from "../styles/styles.ts";
import { contextPath } from "../tasks/context.ts";
import { renderStory, storyOf } from "../tasks/story.ts";
import type { Ticket } from "../tasks/tickets.ts";
import { TRANSITIONS } from "../tasks/tickets.ts";
import { GLANCE, OPERATING, TICKET_CONTEXT } from "./briefing.ts";
import { rank, terms } from "./find.ts";
import { situation } from "./situation.ts";
import { listSkills } from "./skills.ts";

export const tokens = (s: string) => Math.ceil(s.length / 4);

export type Section = { name: string; text: string; tokens: number; trimmed?: boolean };
export type Compiled = { role: Role; system: string; prompt: string; sections: Section[]; rules: string[]; tokens: number };

export type CompileOpts = {
  role: string;
  /** A version of the role to start as (src/roles/roles.ts variants): an experiment's challenger. */
  variant?: string | null;
  ticket?: Ticket | null;
  /** A task without a ticket (a one-shot): its text. */
  task?: string;
  /** Scopes beyond the ticket's repo (voice:x, project:x, path:…). */
  scopes?: string[];
  /** Extra first-message sections (name -> text), kept whole. */
  extra?: Record<string, string>;
  /** How the worker should operate, appended to the task (e.g. the slot and branch for a coder). */
  howTo?: string;
  /** Don't count rules as applied (previews, tests). */
  dryRun?: boolean;
};

/** The skill folders a role can see, by name, from the layers (yours over the app's): those it names, every skill of
 *  a plugin it names (`<plugin>:<skill>`, or a plugin of one skill under its own name), and every skill, built in or
 *  yours, that names the role (`roles: [lead]` in its front matter), so a module's skill reaches a role without the
 *  role naming the module, and goes when the module does. A plugin's or a repo's skill can't add itself to a role. */
export function roleSkills(
  home: Home,
  role: Pick<Role, "skills"> & { name?: string; plugins?: string[] },
): { name: string; path: string }[] {
  const plugins = role.plugins ?? [];
  const all = listLayered(home, "skills", { dirs: true });
  if (role.skills.includes("*")) return all;
  return all.filter(
    (s) =>
      role.skills.includes(s.name) ||
      plugins.some((p) => s.name === p || s.name.startsWith(`${p}:`)) ||
      (!!role.name && (s.origin === "built-in" || s.origin === "yours") && skillRoles(s.path).includes(role.name)),
  );
}

/** The roles a skill names for itself (`roles:` in its SKILL.md's front matter). */
function skillRoles(dir: string): string[] {
  const file = `${dir}/SKILL.md`;
  if (!existsSync(file)) return [];
  const r = frontmatter(readFileSync(file, "utf8")).data.roles;
  return Array.isArray(r) ? r.map(String) : [];
}

/** Skills whose instructions together fit in this many tokens go into the prompt whole. Radar's own are 200 to 400
 *  each, so every built-in role's go in; a big skill of yours is listed instead, to be read when it applies. */
export const SKILL_INLINE_TOKENS = 1500;

/** The label a ticket names a skill it needs with: its run gets that skill on top of its role's. */
export const SKILL_LABEL = "skill:";
/** The skills a ticket names (`skill:<name>` labels). */
export const ticketSkills = (t: { labels: string[] } | null | undefined): string[] =>
  (t?.labels ?? []).filter((l) => l.startsWith(SKILL_LABEL)).map((l) => l.slice(SKILL_LABEL.length));

/** Lines a module adds under an agent's skills about the ones that can't be used as they are on this run (the plugins
 *  module: a plugin skill that isn't ready here, with what to do). `skills`: the names the run gets; `attended`: the
 *  run is the harness's own UI, with the person there. */
export const SKILL_NOTES =
  point<(c: { db: Db; home: Home; cfg?: Partial<Config> }, skills: string[], o: { attended: boolean; lead: boolean }) => string[]>(
    "skill-notes",
  );

/** The skills a role can see, for its prompt: each one's instructions in full when they all fit in `inlineTokens`, so
 *  a model that wouldn't go and read a file still follows them; otherwise the index. A skill's other files are read
 *  on demand from its folder either way. */
export function skillsSection(
  home: Home,
  role: Pick<Role, "skills"> & { name?: string; plugins?: string[] },
  inlineTokens = SKILL_INLINE_TOKENS,
): string {
  const skills = roleSkills(home, role).flatMap((s) => {
    const file = `${s.path}/SKILL.md`;
    return existsSync(file) ? [{ ...s, file, ...frontmatter(readFileSync(file, "utf8")) }] : [];
  });
  if (!skills.length) return "";
  const whole = skills.map(
    (s) => `### Skill: ${s.name}
(${s.data.description ?? ""} Its folder: ${s.path})

${s.body.trim()}`,
  );
  if (tokens(whole.join("\n\n")) > inlineTokens) return skillsIndex(home, role);
  return `## Skills\nHow to do parts of this job well. Follow the ones that apply.\n\n${whole.join("\n\n")}`;
}

/** One line per skill the role can see: name, when to load it, and its folder (for the files beside its SKILL.md).
 *  Loading through `radar skill` is what's counted (src/context/skills.ts), on every harness. */
export function skillsIndex(home: Home, role: Pick<Role, "skills"> & { name?: string; plugins?: string[] }): string {
  const lines = roleSkills(home, role).flatMap((s) => {
    const file = `${s.path}/SKILL.md`;
    if (!existsSync(file)) return [];
    const { data } = frontmatter(readFileSync(file, "utf8"));
    const name = s.name;
    return [`- ${name}: ${data.description ?? ""} (\`radar skill ${name}\`; its folder: ${s.path})`];
  });
  return lines.length
    ? `## Skills\nEach is how to do one part of your job well. Load the one that fits with \`radar skill <name>\` before you start that part, and follow it.\n${lines.join("\n")}`
    : "";
}

/** Skills the role doesn't have that fit this task's words, with how to load each: at most two, none far behind the
 *  best, and each for this kind of work by its name or its "Use when…" clause. What a run needs is in front of it
 *  when it starts, and the rest stays out of its prompt. A skill that names other roles is theirs. */
export function skillHints(home: Home, role: Pick<Role, "skills"> & { name?: string; plugins?: string[] }, query: string): string {
  if (!query.trim()) return "";
  const have = new Set(roleSkills(home, role).map((s) => s.name));
  const others = listSkills(home).filter((s) => {
    const roles = skillRoles(s.path);
    return !have.has(s.name) && (!roles.length || roles.includes(role.name ?? ""));
  });
  const fit = rank(
    query,
    others.map((s) => ({ kind: "skill", name: s.name, what: s.description, use: `radar skill ${s.name}` })),
    { min: 2, limit: 2, exact: true },
  )
    .filter((f, _, all) => f.score >= 0.6 * (all[0]?.score ?? 0))
    .filter((f) => {
      // The work must be what the skill is for: a word of the task in its name or its "Use when…" clause, not only a
      // word its description mentions in passing.
      const said = new Set(terms(`${f.name} ${/\bUse (?:it )?(?:for|when|on|before|after|to|whenever)\b.*/s.exec(f.what)?.[0] ?? f.what}`));
      return terms(query).some((w) => said.has(w));
    });
  return fit.length
    ? `## Skills that may fit this task\nNot among yours, but their descriptions match this work. Load one with \`radar skill <name>\` if it applies.\n${fit.map((f) => `- ${f.name}: ${f.what}`).join("\n")}`
    : "";
}

/** How an agent that may run commands finds one it doesn't know, instead of carrying every list in its prompt. */
export const FIND_HINT =
  "## When you don't know the command\n`radar find \"<what you want to do>\"` lists the commands, skills, settings and workflow node types for a job, best first; `radar help <command>` gives one command's flags.";

/** Who Radar works for: the `me` note's current beliefs (from `radar meet` and everything since) or, before there are
 * any, the start of the note's own text (an imported profile), capped so it never crowds out the task. Empty until
 * there is a `me` note. */
export function personSection(db: Db, maxTokens = 400): string {
  const me = getNote(db, "me");
  if (!me) return "";
  const lines: string[] = [];
  let used = tokens(me.title) + 10;
  for (const b of listBeliefs(db, { note: "me", current: true }).reverse()) {
    const line = `- ${b.claim}`;
    if (used + tokens(line) > maxTokens) break;
    lines.push(line);
    used += tokens(line);
  }
  if (!lines.length && me.body.trim()) {
    const body = me.body.replace(/^#.*\n/, "").trim();
    const cut = body.slice(0, (maxTokens - used) * 4);
    lines.push(cut.length < body.length ? `${cut.slice(0, cut.lastIndexOf("\n"))}\n…` : cut);
  }
  return `## Who you work for\n${me.title}${lines.length ? `\n${lines.join("\n")}` : ""}\n(More: radar get note me.)`;
}

/** Radar's own voice, compactly (traits, do, don't; no examples): how it sounds when it talks as itself. */
export function selfVoiceSection(db: Db, name: string): string {
  if (!name) return "";
  const card = voiceCard(db, name);
  if (!card) return "";
  const list = (label: string, xs: string[] = []) => (xs.length ? `${label}:\n${xs.map((x) => `- ${x}`).join("\n")}` : "");
  const body = [list("How you sound", card.traits), list("Do", card.do), list("Don't", card.dont)].filter(Boolean).join("\n");
  return body ? `## Your voice\n${body}` : "";
}

/** Where things stand, built by code for the roles that talk with the person: what's waiting on them, the queue, and
 * what's been active. Pointers, not content: the agent looks things up when it needs them. */
export function stateSection(db: Db): string {
  const counts = ticketStatusCounts(db);
  const c = (s: string) => counts.find((x) => x.status === s)?.n ?? 0;
  const waiting =
    asks.count(db, { status: "open", for_whom: "person" }) +
    c("review") +
    countParked(db) +
    rules.count(db, { status: "proposed" }) +
    deltas.count(db, { status: "proposed" });
  const notes = recentNotes(db);
  const decisions = latestDecisions(db);
  const repos = repoNames(db);
  const orient = (["goals", "org", "team"] as const).filter((id) => notesTable.count(db, { id }));
  return [
    "## Where things stand",
    `- Waiting on the person: ${waiting} (radar inbox). Tickets: ${c("in_progress")} running, ${c("review")} in review, ${c("todo")} queued, ${c("backlog")} in backlog.`,
    `- Repos: ${repos.length ? repos.join(", ") : "none added yet"}.`,
    notes.length ? `- Recently active: ${notes.map((x) => `${x.title} (note:${x.id})`).join("; ")}.` : "",
    decisions.length ? `- Latest decisions: ${decisions.map((x) => `${x.title} (journal:${x.id})`).join("; ")}.` : "",
    orient.length ? `- Background, when you need it: ${orient.map((id) => `radar get note ${id}`).join(", ")}.` : "",
    "Look anything up before you answer from memory: radar search, radar get, radar inbox.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** What Radar doesn't know yet, for the roles that talk with the person: to be learned as it comes up, not asked all
 * at once. */
export function gapsSection(db: Db, home: Home): string {
  const g = gaps(db, home);
  if (!g.length) return "";
  return `## What you don't know yet\nLearn these as they come up naturally, one at a time and only when it's relevant; never as a questionnaire.\n${g.map((x) => `- ${x.what} (${x.how})`).join("\n")}`;
}

/** How Radar works, for the roles that talk with the person: the shipped manual, with the parts that would drift
 * (the allowed ticket moves, the home's path) filled in from code. */
export function operatingSection(home: Home): string {
  const text = readLayered(home, "prompts", "operating.md");
  if (!text) return "";
  const moves = Object.entries(TRANSITIONS)
    .filter(([, to]) => to.length)
    .map(([from, to]) => `${from} → ${to.join(" | ")}`)
    .join("; ");
  return text
    .replaceAll("{{lifecycle}}", moves)
    .replaceAll("{{home}}", home.root)
    .replace(
      /^\{\{glance\}\}\n/m,
      GLANCE.list()
        .map((l) => `${l}\n`)
        .join(""),
    )
    .replace(
      /^\{\{modules\}\}\n/m,
      OPERATING.list()
        .map((p) => `${p}\n`)
        .join("\n"),
    );
}

/** What modules say about the run's skills that can't be used as they are (SKILL_NOTES), as a section. */
function skillNotes(c: { db: Db; home: Home; cfg?: Partial<Config> }, role: Role): string {
  const names = roleSkills(c.home, role).map((s) => s.name);
  if (!names.length) return "";
  const attended = role.persona || c.cfg?.workerMode === "interactive";
  const lines = SKILL_NOTES.list().flatMap((f) => {
    try {
      return f(c, names, { attended, lead: role.persona });
    } catch {
      return [];
    }
  });
  return lines.length
    ? `## Skills you can't use as they are here
${lines.map((l) => `- ${l}`).join("\n")}`
    : "";
}

/** When the person last talked with the lead (the end of that conversation), for "since you last talked". */
export const lastTalked = (db: Db): number | null => lastJobAt(db, "lead");

const isConfig = (cfg: Partial<Config> | undefined): cfg is Config => !!cfg && typeof cfg.maxWorkers === "number" && !!cfg.budget;

export function compile(c: { db: Db; home: Home; cfg?: Partial<Config> }, o: CompileOpts): Compiled {
  const t = o.ticket ?? null;
  const own = loadRole(c.home, o.role, o.variant);
  // A ticket's `skill:` labels add to its role's skills for this run.
  const named = ticketSkills(t).filter((n) => !own.skills.includes(n));
  const role: Role = named.length ? { ...own, skills: [...own.skills, ...named] } : own;
  const scopes = [...(t?.repo ? [`repo:${t.repo}`] : []), ...(o.scopes ?? [])];

  const rules = role.domains.length ? rulesInScope(c.db, role.domains, scopes) : [];
  const ruleText = rules.length
    ? `## Rules for this work\nThe person's standing rules and accepted preferences. Follow them by default. Break one on purpose only when that clearly serves the person better, and record it: \`radar rule depart <id> --why "…"\`.\n${rules
        .map((r) => `- [${r.id}] (${r.strength}${r.scope === "global" ? "" : `, ${r.scope}`}) ${r.statement}`)
        .join("\n")}`
    : "";

  const persona = role.persona;
  const system: Section[] = [
    // Radar's own identity: who it is and what it answers for. Only Radar (the persona roles) is Radar; a worker told
    // "you are Radar" blurs who's in charge, so workers get their role ("one of Radar's workers") and the stance.
    { name: "soul", text: persona ? (readLayered(c.home, ".", "soul.md") ?? "") : "" },
    { name: "persona", text: persona ? (readLayered(c.home, ".", "persona.md") ?? "") : "" },
    { name: "voice", text: persona ? selfVoiceSection(c.db, c.cfg?.selfVoice ?? "radar") : "" },
    { name: "stance", text: readLayered(c.home, ".", "stance.md") ?? "" },
    { name: "person", text: personSection(c.db) },
    { name: "role", text: `## Your role: ${role.name}\n${role.body}` },
    { name: "rules", text: ruleText },
    { name: "skills", text: skillsSection(c.home, role) },
    { name: "skill-notes", text: skillNotes(c, role) },
    { name: "style", text: styleSection(c.home, c.cfg?.outputStyle ?? "radar") },
    { name: "find", text: role.tools.includes("bash") ? FIND_HINT : "" },
    { name: "operating", text: persona ? operatingSection(c.home) : "" },
    {
      name: "state",
      text: persona
        ? isConfig(c.cfg)
          ? situation({ db: c.db, home: c.home, cfg: c.cfg }, { since: lastTalked(c.db) })
          : stateSection(c.db)
        : "",
    },
    { name: "gaps", text: persona ? gapsSection(c.db, c.home) : "" },
  ].map((s) => ({ ...s, tokens: tokens(s.text) }));

  const taskText = t
    ? [
        `## Ticket ${t.id}: ${t.title}`,
        storySection(c.db, t),
        t.brief ? `### Brief\n${t.brief}` : "",
        t.acceptance.length ? `### Acceptance\n${t.acceptance.map((a) => `- [${a.done ? "x" : " "}] ${a.text}`).join("\n")}` : "",
        t.handoff ? `### Handoff from the last attempt\n${t.handoff}` : "",
        existsSync(contextPath(c.home, t.id))
          ? `### Context\nLonger context: ${contextPath(c.home, t.id)} (read it when you need it).`
          : "",
        ...TICKET_CONTEXT.list().map((f) => {
          try {
            return f(c.db, t.id) ?? "";
          } catch {
            return "";
          }
        }),
      ]
        .filter(Boolean)
        .join("\n\n")
    : (o.task ?? "");

  const query = t ? `${t.title} ${t.brief}` : (o.task ?? "");
  const hits = query
    ? search(c.db, query, { kinds: ["note", "belief", "journal", "rule", "source"], limit: 8 }).filter(
        (h) => !(h.kind === "rule" && rules.some((r) => `rule:${r.id}` === h.ref)),
      )
    : [];
  const memText = hits.length
    ? `## What Radar remembers that may be relevant\n${hits.map((h) => `- ${h.ref} ${h.title}${h.snippet && h.snippet !== h.title ? ` — ${h.snippet.replace(/\s+/g, " ").slice(0, 200)}` : ""}`).join("\n")}\nLook any of these up with \`radar get <kind> <id>\` or search with \`radar search "<words>"\`.`
    : "";

  const first: Section[] = [
    { name: "task", text: taskText },
    // Only a run on a ticket, by its title: a whole brief would match every skill on some word, and a session's
    // opening words aren't its work.
    { name: "skill-hints", text: t ? skillHints(c.home, role, t.title) : "" },
    ...Object.entries(o.extra ?? {}).map(([name, text]) => ({ name, text })),
    { name: "memory", text: memText },
    { name: "how", text: o.howTo ?? "" },
  ].map((s) => ({ ...s, tokens: tokens(s.text) }));

  // Trim to budget: memory first, then the skills index.
  const all = [...system, ...first];
  const total = () => all.reduce((n, s) => n + s.tokens, 0);
  for (const name of ["memory", "skills"]) {
    if (total() <= role.budget) break;
    const s = all.find((x) => x.name === name);
    if (!s?.text) continue;
    // Skills in full that don't fit go back to the index, which may then fit without cutting anything.
    if (name === "skills") {
      const index = skillsIndex(c.home, role);
      if (index.length < s.text.length) {
        s.text = index;
        s.tokens = tokens(s.text);
        s.trimmed = true;
        if (total() <= role.budget) break;
      }
    }
    const over = total() - role.budget;
    const keep = Math.max(0, s.text.length - over * 4);
    s.text = keep > 200 ? `${s.text.slice(0, keep)}\n…(trimmed to fit the context budget)` : "";
    s.tokens = tokens(s.text);
    s.trimmed = true;
  }

  if (!o.dryRun && rules.length)
    markApplied(
      c.db,
      rules.map((r) => r.id),
    );
  const join = (ss: Section[]) =>
    ss
      .filter((s) => s.text.trim())
      .map((s) => s.text.trim())
      .join("\n\n");
  return { role, system: join(system), prompt: join(first), sections: all, rules: rules.map((r) => r.id), tokens: total() };
}

/** The ticket's story as it stands (its description for people), above its brief: what every run on a ticket reads. */
function storySection(db: Db, t: Ticket): string {
  const story = renderStory(storyOf(db, t.id), [], { level: 4 });
  return `### Story (the change's description for people outside Radar)\n${story || "(none written yet)"}`;
}
