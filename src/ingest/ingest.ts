// Meetings in, commitments out. One pipeline, whichever way a meeting arrives (a file, the drop folder, the web UI):
//   1. ingest: the file is read (any format in read.ts), stored as a source and indexed. Its content's hash makes a
//      second copy a no-op, and a changed file a new source. Fast, no model.
//   2. extract: one JSON-only agent run (the ingester role) reads the numbered text and returns commitments,
//      decisions, what was learned and open questions, each citing a line. Radar keeps only items whose line exists,
//      quotes that line as the evidence, and writes the records itself: commitments, journal decisions, and beliefs
//      on notes (basis "reported": someone said it). The source records what came out of it. One reader at a time
//      reads a source, and what it found is recorded once (claims.ts).
// Nothing here runs inside the conductor's loop: the drop folder is emptied by an `ingest` tab the conductor opens.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { type Static, Type } from "typebox";
import { personSection } from "../context/compile.ts";
import { type Actor, type Db, event, tx } from "../data/db.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import * as sources from "../data/tables/sources.ts";
import type { Harness } from "../harness/harness.ts";
import { runRole } from "../harness/index.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { slugify } from "../lib/ids.ts";
import type { Logger } from "../lib/log.ts";
import { local, nowMs, parseWhen } from "../lib/time.ts";
import { createCommitment } from "../memory/commitments.ts";
import { createEntry } from "../memory/journal.ts";
import { addBelief, createNote, getNote } from "../memory/notes.ts";
import { addSource, getSource, type Source, sourceText } from "../memory/sources.ts";
import { chooseRole } from "../tasks/stage-roles.ts";
import { claim, held, markRead, newReader, release } from "./claims.ts";
import { contentHash, IngestError, readFile, readText } from "./read.ts";
import { INGEST_STAGE } from "./stages.ts";

export type IngestCtx = { db: Db; home: Home; cfg: Config; log: Logger; actor: Actor; harness?: Harness };

const O = Type.Optional;
const LINE = Type.Integer({ description: "The line of the transcript it comes from." });
/** What the ingester hands back about a meeting (src/harness/reply.ts). Every field may be missing: `record` keeps
 *  only what quotes the text. */
export const EXTRACTED = Type.Object({
  title: O(Type.String()),
  date: O(Type.Union([Type.String({ description: "YYYY-MM-DD" }), Type.Null()])),
  attendees: O(Type.Array(Type.String())),
  summary: O(Type.String({ description: "Two or three sentences." })),
  commitments: O(
    Type.Array(
      Type.Object({
        owner: O(Type.String()),
        mine: O(Type.Boolean({ description: "Whether the person Radar works for made it." })),
        text: O(Type.String()),
        due: O(Type.Union([Type.String(), Type.Null()])),
        line: O(LINE),
      }),
    ),
  ),
  decisions: O(Type.Array(Type.Object({ title: O(Type.String()), why: O(Type.String()), line: O(LINE) }))),
  learned: O(Type.Array(Type.Object({ about: O(Type.String()), claim: O(Type.String()), line: O(LINE) }))),
  open_questions: O(Type.Array(Type.Object({ text: O(Type.String()), line: O(LINE) }))),
});
export type Extracted = Static<typeof EXTRACTED>;
export type ExtractReport = {
  source: string;
  title: string;
  date: string | null;
  commitments: number;
  mine: number;
  decisions: number;
  learned: number;
  questions: number;
  dropped: number;
  usd: number;
};

/** Stores a meeting (a file's path, or text with a name) as a source. Returns the existing one for a copy. */
export function ingest(
  c: IngestCtx,
  input: { path?: string; text?: string; name?: string; title?: string; date?: string; kind?: string; meta?: Record<string, unknown> },
): { source: Source; duplicate: boolean } {
  const read = input.path ? readFile(input.path) : readText(input.text ?? "", input.name ?? "pasted.txt");
  if (read.text.length < 40) throw new IngestError(`${input.path ? basename(input.path) : "that text"} has almost no text in it`);
  const hash = contentHash(read.text);
  const date = input.date ?? read.date;
  if (date) parseWhen(date, "date"); // junk dates fail here, not later
  // Looked up and stored in one transaction: two passes storing the same file at once get one source.
  const stored = tx(c.db, () => {
    const same = sources.find(c.db, { hash });
    if (same) return { source: getSource(c.db, same.id) as Source, duplicate: true };
    const source = addSource(c.db, c.home, c.actor, {
      kind: input.kind ?? "meeting",
      title: input.title ?? read.title ?? `Meeting ${date ?? local(nowMs(), "date")}`,
      text: read.text,
      hash,
      meta: { format: read.format, ...(input.path ? { file: basename(input.path) } : {}), ...(date ? { date } : {}), ...input.meta },
    });
    return { source, duplicate: false };
  });
  if (!stored.duplicate)
    c.log.info("ingest.stored", `${stored.source.id}: ${stored.source.title} (${read.format}, ${read.text.split("\n").length} lines)`);
  return stored;
}

const MAX_CHARS = 400_000;

/** Runs the extraction pass on a source and records what it found. Throws (and notes the error on the source) when
 * the model's answer can't be used; nothing is written in that case, so retrying is safe. Throws, running nothing,
 * when the source was read already or another pass is reading it. */
export function extract(c: IngestCtx, id: string): ExtractReport {
  const src = getSource(c.db, id);
  if (!src) throw new IngestError(`no source ${id}`);
  const reader = newReader();
  if (!claim(c.db, reader, [id]).length) {
    const read = getSource(c.db, id)?.extracted_at;
    throw new IngestError(
      read
        ? `${id} was already read (${local(read)}); its commitments are in radar get commitments --source ${id}`
        : `${id} is being read by another pass; what it finds shows in radar get commitments --source ${id}`,
    );
  }
  try {
    return readClaimed(c, src);
  } finally {
    release(c.db, reader, [id]);
  }
}

function readClaimed(c: IngestCtx, src: Source): ExtractReport {
  const id = src.id;
  const text = sourceText(src);
  if (!text) throw new IngestError(`${id} has no text to read`);
  const lines = text.split("\n");
  let numbered = lines.map((l, i) => `L${i + 1}: ${l}`).join("\n");
  if (numbered.length > MAX_CHARS)
    numbered = `${numbered.slice(0, MAX_CHARS)}\n[the rest is cut: the meeting was too long to read in one pass]`;
  const hint = [
    `File: ${src.title}`,
    `Meeting date (from the file): ${(src.meta.date as string | undefined) ?? "unknown"}`,
    `Format: ${src.meta.format ?? "text"}`,
  ].join("\n");
  const fail = (why: string): never => {
    sources.patch(c.db, id, { extract_error: why.slice(0, 1000) });
    event(c.db, c.actor, "ingest_failed", null, { source: id, why: why.slice(0, 300) });
    throw new IngestError(`couldn't read ${id}: ${why}`);
  };
  const r = runRole(c, {
    role: chooseRole(c, { stage: INGEST_STAGE.meeting }).role,
    stage: INGEST_STAGE.meeting,
    task: "Read this meeting.",
    input: `${hint}\n\n${numbered}`,
    extra: { "who Radar works for": personSection(c.db) || "(not known yet)" },
    timeoutMs: 15 * 60_000,
    reply: EXTRACTED,
  });
  if (!r.ok || !r.reply) return fail(r.error ?? "the extraction run failed");
  return record(c, src, lines, r.reply, r.usage.costUsd);
}

/** Writes what an extraction found. Separate from `extract` so tests (and other sources of extractions) can use it. */
export function record(c: IngestCtx, src: Source, lines: string[], x: Extracted, usd = 0): ExtractReport {
  const quote = (n: unknown) =>
    typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= lines.length ? (lines[n - 1] as string).trim() : null;
  const cite = (n: number) => `source:${src.id}#L${n}`;
  const okDate = (d: unknown): string | null => {
    if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
    try {
      parseWhen(d, "date");
      return d;
    } catch {
      return null;
    }
  };
  const date = okDate(x.date) ?? (src.meta.date as string | undefined) ?? null;
  const title = (x.title?.trim() || src.title).slice(0, 200);
  let dropped = 0;
  const report: ExtractReport = {
    source: src.id,
    title,
    date,
    commitments: 0,
    mine: 0,
    decisions: 0,
    learned: 0,
    questions: 0,
    dropped: 0,
    usd,
  };
  const questions: { text: string; line: number; quote: string }[] = [];
  tx(c.db, () => {
    if (!markRead(c.db, src.id)) throw new IngestError(`${src.id} was read by another pass meanwhile; nothing recorded twice`);
    for (const k of x.commitments ?? []) {
      const q = quote(k.line);
      if (!q || !k.text?.trim() || !k.owner?.trim()) {
        dropped++;
        continue;
      }
      createCommitment(c.db, c.actor, {
        text: k.text,
        owner: k.owner,
        mine: k.mine === true,
        due: okDate(k.due),
        source: src.id,
        quote: q,
      });
      report.commitments++;
      if (k.mine === true) report.mine++;
    }
    for (const d of x.decisions ?? []) {
      const q = quote(d.line);
      if (!q || !d.title?.trim()) {
        dropped++;
        continue;
      }
      createEntry(c.db, c.actor, {
        type: "decision",
        title: d.title.trim(),
        why: d.why?.trim() ?? "",
        date: date ?? undefined,
        context: `Decided in "${title}"${date ? ` on ${date}` : ""} (${cite(d.line as number)}): “${q}”`,
      });
      report.decisions++;
    }
    for (const l of x.learned ?? []) {
      const q = quote(l.line);
      const about = l.about?.trim();
      if (!q || !about || !l.claim?.trim()) {
        dropped++;
        continue;
      }
      const noteId = slugify(about) || "meetings";
      if (!getNote(c.db, noteId)) createNote(c.db, c.actor, { id: noteId, kind: "topic", title: about });
      addBelief(c.db, c.actor, {
        note: noteId,
        claim: l.claim.trim(),
        basis: "reported",
        evidence: [cite(l.line as number)],
        ...(date ? { valid_from: date } : {}),
      });
      report.learned++;
    }
    for (const o of x.open_questions ?? []) {
      const q = quote(o.line);
      if (!q || !o.text?.trim()) {
        dropped++;
        continue;
      }
      questions.push({ text: o.text.trim(), line: o.line as number, quote: q });
    }
    report.questions = questions.length;
    report.dropped = dropped;
    const meta = {
      ...src.meta,
      ...(date ? { date } : {}),
      attendees: (x.attendees ?? []).filter((a) => typeof a === "string").slice(0, 50),
      summary: x.summary?.trim() ?? "",
      open_questions: questions,
      extracted: { ...report },
    };
    sources.patch(c.db, src.id, { title, meta, extract_error: null });
    event(c.db, c.actor, "meeting_read", null, {
      source: src.id,
      title,
      date,
      commitments: report.commitments,
      mine: report.mine,
      decisions: report.decisions,
      learned: report.learned,
      questions: report.questions,
    });
  });
  if (dropped) c.log.warn("ingest.dropped", `${dropped} item(s) from ${src.id} cited no real line and were left out`);
  return report;
}

/** Meetings stored but not read yet (and not failed), leaving out those a pass is reading now. */
export function unread(db: Db): string[] {
  const reading = held(db);
  return sources
    .list(db, { kind: "meeting", extracted_at: null, extract_error: null }, { order: [["created_at", "asc"]] })
    .map((r) => r.id)
    .filter((id) => !reading.has(id));
}

export function summarize(r: ExtractReport): string {
  const parts = [
    `${r.commitments} commitment${r.commitments === 1 ? "" : "s"}${r.mine ? ` (${r.mine} yours)` : ""}`,
    `${r.decisions} decision${r.decisions === 1 ? "" : "s"}`,
    `${r.learned} thing${r.learned === 1 ? "" : "s"} learned`,
    `${r.questions} open question${r.questions === 1 ? "" : "s"}`,
  ];
  return `${r.source} ${r.title}${r.date ? ` (${r.date})` : ""}: ${parts.join(", ")}${r.usd ? `; $${r.usd.toFixed(2)}` : ""}`;
}

// ---------------------------------------------------------------------------------------------- the drop folder
export const dropDir = (home: Home) => join(home.root, "drop");

/** Files in the drop folder that are done arriving (unchanged for 10 seconds, not a partial download). */
export function dropsReady(home: Home, now = nowMs()): string[] {
  const dir = dropDir(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => !n.startsWith(".") && !/\.(crdownload|part|download|tmp)$/i.test(n))
    .map((n) => join(dir, n))
    .filter((p) => {
      const s = statSync(p, { throwIfNoEntry: false }); // gone: another pass took it
      return !!s?.isFile() && now - s.mtimeMs > 10_000;
    });
}

/** Ingests every ready file in the drop folder: each is stored as a source (and the original removed), or, if it
 * can't be read, moved to drop/failed with the reason logged. Returns the sources to read. */
export function takeDrops(c: IngestCtx): { stored: string[]; duplicates: string[]; failed: { file: string; why: string }[] } {
  const out = { stored: [] as string[], duplicates: [] as string[], failed: [] as { file: string; why: string }[] };
  for (const p of dropsReady(c.home)) {
    const name = basename(p);
    const moveTo = (sub: string) => {
      const d = join(dropDir(c.home), sub);
      mkdirSync(d, { recursive: true });
      renameSync(p, join(d, `${local(nowMs(), "date")}-${name}`));
    };
    try {
      const r = ingest(c, { path: p });
      (r.duplicate ? out.duplicates : out.stored).push(r.source.id);
      rmSync(p, { force: true }); // its text now lives in sources/: one copy, not two
    } catch (e) {
      if (!existsSync(p)) continue; // another pass took it
      out.failed.push({ file: name, why: (e as Error).message });
      c.log.warn("ingest.drop_failed", `${name}: ${(e as Error).message}`);
      event(c.db, c.actor, "ingest_failed", null, { file: name, why: (e as Error).message.slice(0, 300) });
      moveTo("failed");
    }
  }
  return out;
}

export function ensureDropDir(home: Home): string {
  mkdirSync(dropDir(home), { recursive: true });
  return dropDir(home);
}

/** Clears a source's failed read, so it's read again (`radar ingest --retry`). */
export function clearExtractError(db: Db, id: string): void {
  sources.patch(db, id, { extract_error: null });
}

/** Records a pass over the drop folder and the unread (`radar ingest` with no file, the conductor's ingest tab). */
export function notePass(db: Db, status: "ok" | "error"): void {
  jobRuns.insert(db, { job: "ingest", at: nowMs(), status, note: "finished" });
}
