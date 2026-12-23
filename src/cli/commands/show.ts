// `radar show <id>`: a ticket's fields, relations, checkout, context file and history.
import { local } from "../../lib/time.ts";
import { slotOfTicket } from "../../pool/pool.ts";
import { resourceForId, ticketFacts } from "../../resources/registry.ts";
import { contextPath, readContext } from "../../tasks/context.ts";
import { notesOf, renderStory, storyOf } from "../../tasks/story.ts";
import { listStreams, streamOf } from "../../tasks/streams.ts";
import { eventsOf, mustGet, relationsOf } from "../../tasks/tickets.ts";
import { need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";
import { recordOp } from "../records.ts";

export default defineCommand({
  name: "show",
  help: "radar show <id>               a ticket's fields, story, relations, context, notes, history; any other id (ask-, src-, ru-, d-…) as radar get <kind> <id> shows it",
  context: { proc: "cli" },
  run: (c, a) => {
    const id = need(a.pos[0], "an id");
    // Any other record's id shows as `radar get` shows it (src/resources/registry.ts).
    const other = resourceForId(id);
    if (other && other.name !== "ticket") return recordOp(c, "get", { pos: [other.name, id], flags: a.flags });
    const t = mustGet(c.db, id);
    const lines = [
      `${t.id}  ${t.title}`,
      `status ${t.status} · P${t.priority} · ${t.type}${t.repo ? ` · repo ${t.repo}` : ""}${t.base ? ` · base ${t.base}` : ""}${t.branch ? ` · branch ${t.branch}` : ""}`,
      (() => {
        const s = streamOf(c.db, t);
        return s.stream ? `stream ${s.stream} (${s.from})` : listStreams(c.db).length ? "stream: General (matches no stream)" : "";
      })(),
      t.claimed_by ? `claimed by ${t.claimed_by} (epoch ${t.claim_epoch}) until ${local(t.lease_expires_at ?? 0, "time")}` : "",
      ...ticketFacts(c, t).map((f) => `${f.label.toLowerCase()} ${f.text}${f.url ? ` (${f.url})` : ""}`),
      t.attempts ? `attempts ${t.attempts}${t.last_error ? ` · last error: ${t.last_error}` : ""}` : "",
      (() => {
        const story = renderStory(storyOf(c.db, t.id), []);
        return story ? `\nstory (radar story ${t.id}):\n${story}` : "";
      })(),
      t.brief ? `\nbrief:\n${t.brief}` : "",
      t.acceptance.length ? `\nacceptance:\n${t.acceptance.map((x) => `  [${x.done ? "x" : " "}] ${x.text}`).join("\n")}` : "",
      t.handoff ? `\nhandoff:\n${t.handoff}` : "",
    ];
    const rels = relationsOf(c.db, id);
    if (rels.length) lines.push("\nrelations:", ...rels.map((r) => `  ${r.src} ${r.kind} ${r.dst}`));
    const slot = slotOfTicket(c.db, id);
    if (slot) lines.push(`\ncheckout: ${slot.path}`);
    const ctxText = readContext(c.home, id);
    if (ctxText) lines.push(`\ncontext (${contextPath(c.home, id)}):\n${ctxText}`);
    const notes = notesOf(c.db, id);
    if (notes.length) lines.push("\nnotes:", ...notes.map((n) => `  ${local(n.at)}  ${n.by}  ${n.text.replace(/\n/g, "\n    ")}`));
    lines.push("\nhistory:");
    for (const e of eventsOf(c.db, id, 30).reverse())
      lines.push(`  ${local(e.at)}  ${e.actor}  ${e.kind}  ${e.payload === "{}" ? "" : e.payload}`);
    return out(lines.filter((l) => l !== "").join("\n"));
  },
});
