// `radar ingest`: meetings in. A file (or several, or `-` for pasted text) is stored and read now; with no file, the
// drop folder and anything stored but unread are handled (what the conductor's `ingest` tab runs; src/ingest/module.ts).
import { readFileSync } from "node:fs";
import { bool, flag, UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { out } from "../../cli/output.ts";
import { local } from "../../lib/time.ts";
import { listCommitments } from "../../memory/commitments.ts";
import { getSource } from "../../memory/sources.ts";
import { readyToTriage, triage } from "../inbound.ts";
import {
  clearExtractError,
  dropDir,
  ensureDropDir,
  extract,
  type IngestCtx,
  ingest,
  notePass,
  summarize,
  takeDrops,
  unread,
} from "../ingest.ts";
import { FORMATS } from "../read.ts";

/** Reads one stored meeting, and says what came of it (with your own commitments). */
function readOne(ic: IngestCtx, id: string): string {
  try {
    const r = extract(ic, id);
    const mine = listCommitments(ic.db, { source: id, mine: true });
    return [summarize(r), ...mine.map((m) => `   you: ${m.text}${m.due_at ? ` (by ${local(m.due_at, "date")})` : ""}  [${m.id}]`)].join(
      "\n",
    );
  } catch (e) {
    return `${id}: ${(e as Error).message}`;
  }
}

export default defineCommand({
  name: "ingest",
  help: [
    `radar ingest <file>...           read now: ${FORMATS.join(" ")} (a copy is recognised and skipped)`,
    'radar ingest - --title "…"       pasted text from stdin       [--date YYYY-MM-DD] [--no-read: store only]',
    "radar ingest                     the drop folder (~/.radar/drop), anything stored but unread, and messages to triage",
    "radar ingest --retry <src-id>    read a meeting again after a failed read",
  ],
  context: { proc: "ingest", console: "info" },
  run: (c, a) => {
    const ic: IngestCtx = { db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor: "agent:ingester" }; // what a meeting says is reported, not the person's own word
    const files = a.pos;
    const lines: string[] = [];
    const retry = flag(a, "retry");
    if (retry) {
      if (!getSource(c.db, retry)) throw new UsageError(`no source ${retry}`);
      clearExtractError(c.db, retry);
      return out(readOne(ic, retry));
    }
    if (!files.length) {
      // The tab the conductor opens: empty the drop folder, then read everything unread, one at a time.
      ensureDropDir(c.home);
      let status: "ok" | "error" = "ok";
      try {
        const d = takeDrops(ic);
        for (const f of d.failed) lines.push(`couldn't use ${f.file} (moved to ${dropDir(c.home)}/failed): ${f.why}`);
        if (d.duplicates.length) lines.push(`already had: ${d.duplicates.join(", ")}`);
        const todo = unread(c.db);
        const ready = readyToTriage(c);
        const messages = ready.ids;
        if (ready.why) lines.push(`${ready.waiting} customer conversation(s) wait: ${ready.why}`);
        if (!todo.length && !messages.length && !d.failed.length)
          lines.push(`Nothing to read. Drop meeting notes or transcripts in ${dropDir(c.home)}, or: radar ingest <file>`);
        for (const id of todo) {
          process.stdout.write(`reading ${id} ${getSource(c.db, id)?.title ?? ""}…\n`);
          lines.push(readOne(ic, id));
        }
        // Messages from services, a batch at a time; requests the triager finds are proposals, not the person's word.
        for (let left = messages; left.length; left = readyToTriage(c).ids) {
          process.stdout.write(`triaging ${Math.min(left.length, 40)} message(s)…\n`);
          try {
            const r = triage({ ...ic, actor: "agent:triager" }, left);
            if (!r) break;
            lines.push(
              `triaged ${r.read} message(s): ${r.proposals.length ? `proposed ${r.proposals.join(", ")}` : "nothing to propose"}; ${r.commitments} commitment(s)`,
            );
          } catch (e) {
            lines.push((e as Error).message);
            break;
          }
        }
      } catch (e) {
        status = "error";
        throw e;
      } finally {
        notePass(c.db, status);
      }
      return out(lines.join("\n"));
    }
    const meta = { title: flag(a, "title"), date: flag(a, "date"), kind: flag(a, "kind") };
    for (const f of files) {
      const r =
        f === "-"
          ? ingest(ic, { text: readFileSync(0, "utf8"), name: meta.title ? `${meta.title}.txt` : "pasted.txt", ...meta })
          : ingest(ic, { path: f, ...meta });
      if (r.duplicate) {
        lines.push(`${f}: already have it as ${r.source.id} (${r.source.title})`);
        continue;
      }
      if (bool(a, "no-read")) {
        lines.push(`${f}: stored as ${r.source.id}; the conductor reads it next (or radar ingest)`);
        continue;
      }
      process.stdout.write(`reading ${r.source.id} ${r.source.title}…\n`);
      lines.push(readOne(ic, r.source.id));
    }
    return out(lines.join("\n"));
  },
});
