// The `prs` table. Pull requests Radar looks after (src/prs/prs.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const PrRow = Type.Object({
  key: Type.String(),
  owner: Type.String(),
  name: Type.String(),
  number: Type.Integer(),
  kind: Type.Union([Type.Literal("ours"), Type.Literal("review")]),
  repo: Nullable(Type.String()),
  ticket: Nullable(Type.String()),
  node_id: Nullable(Type.String()),
  title: Type.String(),
  url: Type.String(),
  head_ref: Nullable(Type.String()),
  head_sha: Nullable(Type.String()),
  base_ref: Nullable(Type.String()),
  state: Type.String(),
  fingerprint: Nullable(Type.String()),
  /** JSON text: the last read's summary (src/prs/prs.ts prStatus parses it). `touchReadAt` edits it in SQL. */
  status: Type.String(),
  adopted_by: Nullable(Type.String()),
  created_at: Type.Integer(),
  updated_at: Type.Integer(),
  /** 1: Radar spends workers on it (shepherd rounds, or a review when yours is requested); 0: only read and shown. */
  shepherd: Type.Integer(),
  /** JSON list of what starts a round on it (reviews, checks, conflicts, behind); null: the prShepherdOn setting. */
  shepherd_on: Nullable(Type.String()),
  /** JSON: the base build of its merge commit as last read, once it merged while shepherded (src/prs/closeout.ts). */
  base_build: Nullable(Type.String()),
});
export type PrRow = Static<typeof PrRow>;
export type PrInsert = InsertOf<PrRow, "key" | "owner" | "name" | "number" | "kind" | "created_at" | "updated_at">;
export type PrPatch = Partial<Omit<PrRow, "key">>;

export const table = defineTable({ name: "prs", row: PrRow, key: ["key"] });

export const get = (db: Db, key: string): PrRow | undefined => table.get(db, { key });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: PrInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, key: string, p: PrPatch): number => table.patch(db, { key }, p);
export const remove = (db: Db, key: string): number => table.remove(db, { key });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** The PR whose own (shepherd) ticket this is; review tickets aren't. */
export const keyOfOwnTicket = (db: Db, ticket: string): string | null =>
  (stmt(db, "SELECT key FROM prs WHERE ticket = ? AND kind != 'review'").get(ticket) as { key: string } | undefined)?.key ?? null;

/** A PR as a read found it: inserted, or its GitHub-side fields brought up to date (kind, repo, adopted_by, shepherd and
 *  created_at only on insert). */
export function upsertRead(
  db: Db,
  r: Pick<
    PrRow,
    | "key"
    | "owner"
    | "name"
    | "number"
    | "kind"
    | "repo"
    | "node_id"
    | "title"
    | "url"
    | "head_ref"
    | "head_sha"
    | "base_ref"
    | "state"
    | "adopted_by"
    | "created_at"
    | "updated_at"
    | "shepherd"
  >,
): void {
  stmt(
    db,
    `INSERT INTO prs (key, owner, name, number, kind, repo, node_id, title, url, head_ref, head_sha, base_ref, state, adopted_by, created_at, updated_at, shepherd)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(key) DO UPDATE SET node_id=excluded.node_id, title=excluded.title, url=excluded.url, head_ref=excluded.head_ref,
       head_sha=excluded.head_sha, base_ref=excluded.base_ref, state=excluded.state, updated_at=excluded.updated_at`,
  ).run(
    r.key,
    r.owner,
    r.name,
    r.number,
    r.kind,
    r.repo,
    r.node_id,
    r.title,
    r.url,
    r.head_ref,
    r.head_sha,
    r.base_ref,
    r.state,
    r.adopted_by,
    r.created_at,
    r.updated_at,
    r.shepherd,
  );
}

/** A PR handed to Radar: inserted as its own, or an existing row turned into one (open, shepherded, fingerprint reset). */
export function upsertAdopted(
  db: Db,
  r: Pick<PrRow, "key" | "owner" | "name" | "number" | "repo" | "adopted_by" | "created_at" | "updated_at">,
): void {
  stmt(
    db,
    `INSERT INTO prs (key, owner, name, number, kind, repo, adopted_by, created_at, updated_at) VALUES (?,?,?,?, 'ours', ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET kind = 'ours', state = 'OPEN', adopted_by = excluded.adopted_by, fingerprint = NULL, shepherd = 1, updated_at = excluded.updated_at`,
  ).run(r.key, r.owner, r.name, r.number, r.repo, r.adopted_by, r.created_at, r.updated_at);
}

/** Moves the last read's `readAt` in `status` to `at`, when the status has one (an unchanged PR read again). */
export const touchReadAt = (db: Db, key: string, at: number): void => {
  stmt(db, "UPDATE prs SET status = json_set(status, '$.readAt', ?) WHERE key = ? AND json_extract(status, '$.readAt') IS NOT NULL").run(
    at,
    key,
  );
};

/** What opening (or finding) the PR for a branch learned; the node id only when GitHub gave one. */
export const recordOpened = (
  db: Db,
  key: string,
  r: { head_ref: string; head_sha: string; url: string; title: string; node_id: string | null },
): void => {
  stmt(
    db,
    "UPDATE prs SET head_ref = ?, head_sha = ?, url = ?, title = ?, adopted_by = NULL, node_id = COALESCE(?, node_id) WHERE key = ?",
  ).run(r.head_ref, r.head_sha, r.url, r.title, r.node_id, key);
};
