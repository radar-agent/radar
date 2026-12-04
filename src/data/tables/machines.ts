// The `machines` table. Where workers run (src/machines/machines.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

/** What a worker machine reports on every poll (src/machines/machines.ts NodeOffers), as last stored. */
export const MachineOffers = Type.Object({
  harnesses: Type.Optional(Type.Array(Type.String())),
  connections: Type.Optional(
    Type.Record(
      Type.String(),
      Type.Object({
        ready: Type.Boolean(),
        why: Nullable(Type.String()),
        custom: Type.Boolean(),
        models: Type.Optional(Type.Array(Type.String())),
      }),
    ),
  ),
});

export const MachineRow = Type.Object({
  name: Type.String(),
  kind: Type.String(),
  host: Nullable(Type.String()),
  enabled: Type.Integer(),
  max_workers: Nullable(Type.Integer()),
  cpus: Nullable(Type.Integer()),
  ram_gb: Nullable(Type.Number()),
  vram_gb: Nullable(Type.Number()),
  gpu: Nullable(Type.String()),
  labels: Type.Array(Type.String()),
  notes: Type.String(),
  created_at: Type.Integer(),
  updated_at: Type.Integer(),
  token_hash: Nullable(Type.String()),
  last_seen: Nullable(Type.Integer()),
  offers: MachineOffers,
  version: Nullable(Type.String()),
  refused: Nullable(Type.String()),
  noted_online: Nullable(Type.Integer()),
  /** Per repo, what this machine sets for it (src/machines/machines.ts MachineRepo). */
  repo_settings: Type.Record(Type.String(), Type.Record(Type.String(), Type.Unknown())),
});
export type MachineRow = Static<typeof MachineRow>;
export type MachineInsert = InsertOf<MachineRow, "name" | "created_at" | "updated_at">;
export type MachinePatch = Partial<Omit<MachineRow, "name">>;

export const table = defineTable({ name: "machines", row: MachineRow, key: ["name"], json: ["labels", "offers", "repo_settings"] });

export const get = (db: Db, name: string): MachineRow | undefined => table.get(db, { name });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: MachineInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, name: string, p: MachinePatch): number => table.patch(db, { name }, p);
export const remove = (db: Db, name: string): number => table.remove(db, { name });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** The worker machine (kind 'node') whose token hashes to `hash`, or null. Every worker API request asks. */
export function nodeByToken(db: Db, hash: string): string | null {
  const row = stmt(db, "SELECT name FROM machines WHERE token_hash = ? AND kind = 'node'").get(hash) as { name: string } | undefined;
  return row?.name ?? null;
}

/** Makes `local`, this machine, with what was detected (once: a second call changes nothing). */
export function insertLocal(
  db: Db,
  name: string,
  cpus: number | null,
  ramGb: number | null,
  vramGb: number | null,
  gpu: string | null,
  createdAt: number,
  updatedAt: number,
): void {
  stmt(
    db,
    "INSERT OR IGNORE INTO machines (name, kind, host, enabled, max_workers, cpus, ram_gb, vram_gb, gpu, labels, notes, created_at, updated_at) VALUES (?, 'local', NULL, 1, NULL, ?, ?, ?, ?, '[]', '', ?, ?)",
  ).run(name, cpus, ramGb, vramGb, gpu, createdAt, updatedAt);
}

/** Every machine, `local` first, then by name. */
export function listLocalFirst(db: Db): MachineRow[] {
  return (stmt(db, "SELECT * FROM machines ORDER BY kind = 'local' DESC, name").all() as Record<string, unknown>[]).map(table.decode);
}

/** Worker machines that have joined (they hold a token), with when each was last heard and seen online. */
export function joinedNodes(db: Db): { name: string; last_seen: number | null; noted_online: number | null }[] {
  return stmt(db, "SELECT name, last_seen, noted_online FROM machines WHERE kind = 'node' AND token_hash IS NOT NULL").all() as {
    name: string;
    last_seen: number | null;
    noted_online: number | null;
  }[];
}

/** What a worker machine said on its poll: its offers (JSON text), and what it detected of itself where it said. */
export function notePoll(
  db: Db,
  name: string,
  offers: string,
  cpus: number | null,
  ramGb: number | null,
  gpu: string | null,
  host: string | null,
): void {
  stmt(
    db,
    "UPDATE machines SET offers = ?, cpus = COALESCE(?, cpus), ram_gb = COALESCE(?, ram_gb), gpu = COALESCE(?, gpu), host = COALESCE(?, host) WHERE name = ?",
  ).run(offers, cpus, ramGb, gpu, host, name);
}
