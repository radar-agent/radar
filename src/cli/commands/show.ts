// `radar show <id>`: a ticket's fields, relations, checkout, context file and history.
import { local } from "../../lib/time.ts";
import { slotOfTicket } from "../../pool/pool.ts";
import { contextPath, readContext } from "../../tasks/context.ts";
import { listStreams, streamOf } from "../../tasks/streams.ts";
import { eventsOf, mustGet, relationsOf } from "../../tasks/tickets.ts";
import { need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";
import { recordOp } from "../records.ts";

/** The resource an id's prefix names, for ids that aren't tickets' (`radar show ask-…` is `radar get ask ask-…`). */
const BY_PREFIX: Record<string, string> = {
  ask: "ask",
  src: "source",
  ru: "rule",
  cm: "commitment",
  d: "journal",
  r: "journal",
  x: "journal",
  dr: "draft",
  ed: "edit",
  vx: "voice",
};

export default defineCommand({
  name: "show",
  help: "radar show <id>               a ticket's fields, relations, context, history; any other id (ask-, src-, ru-, d-…) as radar get shows it",
  context: { proc: "cli" },
  run: (c, a) => {
    const id = need(a.pos[0], "an id");
    const other = /^([a-z]+)-[a-z0-9]{6}$/.exec(id)?.[1];
    if (other && other !== "rd" && BY_PREFIX[other]) return recordOp(c, "get", { pos: [BY_PREFIX[other], id], flags: a.flags });
    const t = mustGet(c.db, id);
    const lines = [
      `${t.id}  ${t.title}`,
      `status ${t.status} · P${t.priority} · ${t.type}${t.repo ? ` · repo ${t.repo}` : ""}${t.branch ? ` · branch ${t.branch}` : ""}`,
      (() => {
        const s = streamOf(c.db, t);
        return s.stream ? `stream ${s.stream} (${s.from})` : listStreams(c.db).length ? "stream: General (matches no stream)" : "";
      })(),
      t.claimed_by ? `claimed by ${t.claimed_by} (epoch ${t.claim_epoch}) until ${local(t.lease_expires_at ?? 0, "time")}` : "",
      t.attempts ? `attempts ${t.attempts}${t.last_error ? ` · last error: ${t.last_error}` : ""}` : "",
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
    lines.push("\nhistory:");
    for (const e of eventsOf(c.db, id, 30).reverse())
      lines.push(`  ${local(e.at)}  ${e.actor}  ${e.kind}  ${e.payload === "{}" ? "" : e.payload}`);
    return out(lines.filter((l) => l !== "").join("\n"));
  },
});
