// `radar story <id> [set|write|note|met …]`: a ticket's story (src/tasks/story.ts), its description for people kept
// current, and its notes.
import { local } from "../../lib/time.ts";
import {
  meetAcceptance,
  noteStory,
  notesOf,
  parseStory,
  renderStory,
  SECTION_INFO,
  SECTIONS,
  sectionOf,
  setStory,
  storyOf,
} from "../../tasks/story.ts";
import { mustGet, TicketError } from "../../tasks/tickets.ts";
import { flag, need, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

const VERBS = ["set", "write", "note", "met"] as const;

export default defineCommand({
  name: "story",
  text: { pos: 2, flags: ["evidence"] },
  flags: ["evidence"],
  help: [
    "radar story <id>                       its story: the description for people (kept current) and the notes",
    `radar story <id> set <section> "…"     replace one section (empty takes it out): ${SECTIONS.join(", ")}`,
    'radar story <id> write "<markdown>"    replace each section the markdown names (## Why, ## Scope, …; text before the first heading is the summary)',
    'radar story <id> note "…"              add a note: evidence or a finding that backs the story without changing it',
    'radar story <id> met <n> [--evidence "…"]   tick acceptance item n as met; the evidence becomes a note',
  ],
  context: { proc: "cli", console: "off" },
  run: (c, a) => {
    const id = need(a.pos[0], "ticket id");
    const verb = a.pos[1];
    try {
      if (verb === undefined) {
        const t = mustGet(c.db, id);
        const story = storyOf(c.db, t.id);
        const notes = notesOf(c.db, t.id);
        const body = renderStory(story, t.acceptance);
        const missing = SECTIONS.filter((k) => !story[k]);
        return out(
          [
            `${t.id}: ${t.title}`,
            "",
            body || "(no story yet)",
            missing.length ? `\nNot written yet: ${missing.map((k) => `${k} (${SECTION_INFO[k].holds})`).join("; ")}` : "",
            notes.length
              ? `\n## Notes\n\n${notes.map((n) => `- ${local(n.at).slice(0, 16)} ${n.by} (${n.kind}): ${n.text}`).join("\n")}`
              : "",
          ]
            .filter((l) => l !== "")
            .join("\n"),
        );
      }
      if (verb === "set") {
        const section = sectionOf(need(a.pos[2], `a section (${SECTIONS.join(", ")})`));
        if (!section) throw new UsageError(`a section is one of ${SECTIONS.join(", ")}`);
        const changed = setStory(c.db, c.actor, id, { [section]: a.pos.slice(3).join(" ") });
        return out(
          changed.length ? `${id}: ${section} ${a.pos.slice(3).join(" ").trim() ? "set" : "taken out"}` : `${id}: ${section} unchanged`,
        );
      }
      if (verb === "write") {
        const changed = setStory(c.db, c.actor, id, parseStory(need(a.pos.slice(2).join(" "), "the story as markdown")));
        return out(changed.length ? `${id}: ${changed.join(", ")} written` : `${id}: unchanged`);
      }
      if (verb === "note") {
        noteStory(c.db, c.actor, id, need(a.pos.slice(2).join(" "), "the note"));
        return out(`noted on ${id}`);
      }
      if (verb === "met") {
        const n = Number(need(a.pos[2], "the acceptance item's number (radar story <id> lists them)"));
        const t = meetAcceptance(c.db, c.actor, id, n, flag(a, "evidence") ?? null);
        return out(`${id}: met ${t.acceptance[n - 1]?.text ?? n}`);
      }
      throw new UsageError(`radar story <id> ${VERBS.join("|")}: no verb ${verb}`);
    } catch (e) {
      if (e instanceof TicketError) throw new UsageError(e.message);
      throw e;
    }
  },
});
