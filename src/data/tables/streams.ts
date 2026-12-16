// The `streams` table. Workstreams: named groups of work with workers and checkouts set aside (src/tasks/streams.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const StreamRow = Type.Object({
  name: Type.String(),
  title: Type.String(),
  /** Which tickets are in it (src/tasks/streams.ts StreamMatch). */
  match: Type.Object({
    epics: Type.Optional(Type.Array(Type.String())),
    bases: Type.Optional(Type.Array(Type.String())),
    repos: Type.Optional(Type.Array(Type.String())),
    titles: Type.Optional(Type.Array(Type.String())),
  }),
  reserve: Type.Integer(),
  /** {repo: n}: checkouts set aside in each repo. */
  checkouts: Type.Record(Type.String(), Type.Number()),
  lend: Type.Integer(),
  cap: Nullable(Type.Integer()),
  priority: Type.Integer(),
  land: Nullable(Type.String()),
  created_at: Type.Integer(),
  updated_at: Type.Integer(),
  land_by: Nullable(Type.String()),
  goal: Type.String(),
  milestone: Type.String(),
  done_when: Type.String(),
  autonomy: Nullable(Type.Integer()),
  autonomy_max: Nullable(Type.Integer()),
  pinned: Type.Integer(),
  held_why: Nullable(Type.String()),
  held_since: Nullable(Type.Integer()),
  held_until: Nullable(Type.Integer()),
  /** 1: the hold stops everything, PR follow-through included; 0: new work only. */
  held_all: Type.Integer(),
  held_by: Nullable(Type.String()),
  /** The branch a ticket filed into it without a base of its own starts from; null: the repo's. */
  default_base: Nullable(Type.String()),
  /** 1: it runs work as it arrives, and is never reported starved or planned. */
  on_demand: Type.Integer(),
});
export type StreamRow = Static<typeof StreamRow>;
export type StreamInsert = InsertOf<StreamRow, "name" | "created_at" | "updated_at">;
export type StreamPatch = Partial<Omit<StreamRow, "name">>;

export const table = defineTable({ name: "streams", row: StreamRow, key: ["name"], json: ["match", "checkouts"] });

export const get = (db: Db, name: string): StreamRow | undefined => table.get(db, { name });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: StreamInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, name: string, p: StreamPatch): number => table.patch(db, { name }, p);
export const remove = (db: Db, name: string): number => table.remove(db, { name });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Creates the stream or, by name, replaces what `stream set` changes (src/tasks/streams.ts): never its created_at, its
 *  autonomy or its hold. */
export function upsert(
  db: Db,
  s: Pick<
    StreamRow,
    | "name"
    | "title"
    | "match"
    | "reserve"
    | "checkouts"
    | "lend"
    | "cap"
    | "priority"
    | "land"
    | "land_by"
    | "goal"
    | "milestone"
    | "done_when"
    | "default_base"
    | "on_demand"
    | "created_at"
    | "updated_at"
  >,
): void {
  stmt(
    db,
    `INSERT INTO streams (name, title, match, reserve, checkouts, lend, cap, priority, land, land_by, goal, milestone, done_when, default_base, on_demand, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(name) DO UPDATE SET title=excluded.title, match=excluded.match, reserve=excluded.reserve, checkouts=excluded.checkouts, lend=excluded.lend,
       cap=excluded.cap, priority=excluded.priority, land=excluded.land, land_by=excluded.land_by, goal=excluded.goal, milestone=excluded.milestone,
       done_when=excluded.done_when, default_base=excluded.default_base, on_demand=excluded.on_demand, updated_at=excluded.updated_at`,
  ).run(
    s.name,
    s.title,
    JSON.stringify(s.match),
    s.reserve,
    JSON.stringify(s.checkouts),
    s.lend,
    s.cap,
    s.priority,
    s.land,
    s.land_by,
    s.goal,
    s.milestone,
    s.done_when,
    s.default_base,
    s.on_demand,
    s.created_at,
    s.updated_at,
  );
}
