// The `repos` table. Repos Radar works in, each with its checkout pool's settings (src/pool/repos.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const RepoRow = Type.Object({
  name: Type.String(),
  path: Type.String(),
  pool_size: Type.Integer(),
  base: Type.String(),
  install: Nullable(Type.Array(Type.String())),
  lockfiles: Type.Array(Type.String()),
  fetch: Type.Integer(),
  created_at: Type.Integer(),
  fetch_remote: Type.String(),
  push_remote: Nullable(Type.String()),
  push_on: Type.String(),
  branch_prefix: Type.String(),
  updated_at: Nullable(Type.Integer()),
  risk: Type.String(),
  land: Type.String(),
  steps: Type.Record(Type.String(), Type.Unknown()),
  trunk_push: Type.String(),
  land_by: Type.String(),
  ignore_checks: Type.Array(Type.String()),
});
export type RepoRow = Static<typeof RepoRow>;
export type RepoInsert = InsertOf<RepoRow, "name" | "path" | "pool_size" | "base" | "created_at">;
export type RepoPatch = Partial<Omit<RepoRow, "name">>;

export const table = defineTable({ name: "repos", row: RepoRow, key: ["name"], json: ["install", "lockfiles", "steps", "ignore_checks"] });

export const get = (db: Db, name: string): RepoRow | undefined => table.get(db, { name });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: RepoInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, name: string, p: RepoPatch): number => table.patch(db, { name }, p);
export const remove = (db: Db, name: string): number => table.remove(db, { name });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** A worker machine's own copy of a hub repo (src/node/node.ts): made, or brought in line with the hub's settings. Never
 *  fetches or pushes by itself. install, lockfiles and steps come as their JSON text. */
export function upsertNodeRepo(
  db: Db,
  r: {
    name: string;
    path: string;
    pool_size: number;
    base: string;
    install: string | null;
    lockfiles: string;
    branch_prefix: string;
    risk: string;
    land: string;
    created_at: number;
    steps: string;
  },
): void {
  stmt(
    db,
    `INSERT INTO repos (name, path, pool_size, base, install, lockfiles, fetch, fetch_remote, push_remote, push_on, branch_prefix, risk, land, created_at, steps)
     VALUES (?,?,?,?,?,?,0,'origin',NULL,'never',?,?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET path = excluded.path, pool_size = excluded.pool_size, steps = excluded.steps, install = excluded.install, lockfiles = excluded.lockfiles, branch_prefix = excluded.branch_prefix, risk = excluded.risk, land = excluded.land`,
  ).run(r.name, r.path, r.pool_size, r.base, r.install, r.lockfiles, r.branch_prefix, r.risk, r.land, r.created_at, r.steps);
}

/** A repo's path (its clone), by name. */
export function pathOf(db: Db, name: string | null): string | undefined {
  return (stmt(db, "SELECT path FROM repos WHERE name = ?").get(name) as { path: string } | undefined)?.path;
}
