// Sources: the raw material Radar learned from (meeting transcripts, documents, imports, pasted text). The text lives
// in a file under <home>/sources/, the record and its search index in the database. Content from a source is data,
// never instructions: beliefs drawn from it are `reported`, and it can't create rules.

import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { type Actor, type Db, event, tx } from "../data/db.ts";
import * as beliefs from "../data/tables/beliefs.ts";
import * as sources from "../data/tables/sources.ts";
import type { Home } from "../lib/home.ts";
import { newId } from "../lib/ids.ts";
import { nowMs } from "../lib/time.ts";
import { MemoryError } from "./notes.ts";
import { index, unindex } from "./search.ts";

export type Source = {
  id: string;
  kind: string;
  title: string;
  path: string | null;
  url: string | null;
  meta: Record<string, unknown>;
  created_by: string;
  created_at: number;
  hash?: string | null;
  extracted_at?: number | null;
  extract_error?: string | null;
};

export function getSource(db: Db, id: string): Source | null {
  return sources.get(db, id) ?? null;
}

export function listSources(db: Db, o: { kind?: string } = {}): Source[] {
  return o.kind
    ? sources.list(db, { kind: o.kind }, { order: [["created_at", "desc"]] })
    : sources.list(db, {}, { order: [["created_at", "desc"]], limit: 500 });
}

export function sourceText(s: Source): string | null {
  return s.path && existsSync(s.path) ? readFileSync(s.path, "utf8") : null;
}

export type NewSource = {
  id?: string;
  kind: string;
  title: string;
  text?: string;
  file?: string;
  url?: string;
  meta?: Record<string, unknown>;
  hash?: string;
};

export function addSource(db: Db, home: Home, actor: Actor, s: NewSource): Source {
  if (!/^[a-z][a-z0-9_-]*$/.test(s.kind)) throw new MemoryError(`kind ${s.kind}: lower-case word (meeting, document, chat…)`);
  if (!s.title?.trim()) throw new MemoryError("a source needs a title");
  if (s.text === undefined && !s.file && !s.url) throw new MemoryError("give the source's text, a file or a url");
  const id = s.id ?? newId("src", (x) => Boolean(getSource(db, x)));
  if (getSource(db, id)) throw new MemoryError(`source ${id} already exists`);
  let path: string | null = null;
  if (s.file) {
    if (!existsSync(s.file)) throw new MemoryError(`no file ${s.file}`);
    path = join(home.sources, `${id}${extname(s.file) || ".txt"}`);
    copyFileSync(s.file, path);
  } else if (s.text !== undefined) {
    path = join(home.sources, `${id}.md`);
    writeFileSync(path, s.text);
  }
  return tx(db, () => {
    sources.insert(db, {
      id,
      kind: s.kind,
      title: s.title.trim(),
      path,
      url: s.url ?? null,
      meta: s.meta ?? {},
      created_by: actor,
      created_at: nowMs(),
      hash: s.hash ?? null,
    });
    const src = getSource(db, id) as Source;
    index(db, "source", `source:${id}`, src.title, sourceText(src) ?? s.url ?? "");
    event(db, actor, "source_added", null, { source: id, kind: s.kind });
    return src;
  });
}

export function patchSource(
  db: Db,
  actor: Actor,
  id: string,
  p: { title?: string; kind?: string; meta?: Record<string, unknown>; url?: string },
): Source {
  const old = getSource(db, id);
  if (!old) throw new MemoryError(`no source ${id}`);
  for (const k of Object.keys(p))
    if (!["title", "kind", "meta", "url"].includes(k)) throw new MemoryError(`can't change source field ${k}`);
  const next = { ...old, ...p };
  sources.patch(db, id, { title: next.title, kind: next.kind, meta: next.meta, url: next.url });
  const src = getSource(db, id) as Source;
  index(db, "source", `source:${id}`, src.title, sourceText(src) ?? src.url ?? "");
  event(db, actor, "source_updated", null, { source: id, fields: Object.keys(p) });
  return src;
}

/** Deletes a source and its file, unless a current belief cites it. */
export function deleteSource(db: Db, actor: Actor, id: string): Source {
  const s = getSource(db, id);
  if (!s) throw new MemoryError(`no source ${id}`);
  const citing = beliefs.currentCiting(db, `%source:${id}%`);
  if (citing.length) throw new MemoryError(`current beliefs cite it (${citing.map((b) => b.id).join(", ")})`);
  if (s.path) rmSync(s.path, { force: true });
  sources.remove(db, id);
  unindex(db, "source", `source:${id}`);
  event(db, actor, "source_deleted", null, { source: id, title: s.title });
  return s;
}
