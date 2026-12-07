// The `pr_items` table. What's been handled on a PR and how many rounds each finding has survived (src/prs/rounds.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const PrItemRow = Type.Object({
  pr: Type.String(),
  item: Type.String(),
  rounds: Type.Integer(),
  disposition: Nullable(Type.String()),
  note: Nullable(Type.String()),
  at: Type.Integer(),
  fingerprint: Nullable(Type.String()),
  pending: Type.Integer(),
});
export type PrItemRow = Static<typeof PrItemRow>;
export type PrItemInsert = InsertOf<PrItemRow, "pr" | "item" | "at">;
export type PrItemPatch = Partial<Omit<PrItemRow, "pr" | "item">>;

export const table = defineTable({ name: "pr_items", row: PrItemRow, key: ["pr", "item"] });

export const get = (db: Db, key: Pick<PrItemRow, "pr" | "item">): PrItemRow | undefined => table.get(db, key);
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: PrItemInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, key: Pick<PrItemRow, "pr" | "item">, p: PrItemPatch): number => table.patch(db, key, p);
export const remove = (db: Db, key: Pick<PrItemRow, "pr" | "item">): number => table.remove(db, key);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** The findings handed to a round that hasn't run yet. */
export const pendingItems = (db: Db, pr: string): string[] =>
  (stmt(db, "SELECT item FROM pr_items WHERE pr = ? AND pending = 1").all(pr) as { item: string }[]).map((r) => r.item);

/** A round ran on the PR's pending findings: they're no longer pending, and (unless it was queued by hand) each has
 *  survived one more round. */
export const endRound = (db: Db, pr: string, at: number, counted: boolean): void => {
  stmt(db, `UPDATE pr_items SET ${counted ? "rounds = rounds + 1, " : ""}pending = 0, at = ? WHERE pr = ? AND pending = 1`).run(at, pr);
};

/** Pending findings no longer in what needs doing (`items`, the current read's keys) aren't pending any more. */
export const unpendExcept = (db: Db, pr: string, items: string[]): void => {
  stmt(db, `UPDATE pr_items SET pending = 0 WHERE pr = ? AND pending = 1 AND item NOT IN (${items.map(() => "?").join(",")})`).run(
    pr,
    ...items,
  );
};

/** A finding handed to a round the follower queued: pending, with the fingerprint it has now. */
export const markPending = (db: Db, pr: string, item: string, at: number, fingerprint: string | null): void => {
  stmt(
    db,
    "INSERT INTO pr_items (pr, item, rounds, pending, at, fingerprint) VALUES (?, ?, 0, 1, ?, ?) ON CONFLICT(pr, item) DO UPDATE SET pending = 1, fingerprint = excluded.fingerprint",
  ).run(pr, item, at, fingerprint);
};

/** A finding handed to a round queued by hand: pending; an existing row keeps its fingerprint. */
export const markPendingKeepFingerprint = (db: Db, pr: string, item: string, at: number, fingerprint: string | null): void => {
  stmt(
    db,
    "INSERT INTO pr_items (pr, item, rounds, pending, at, fingerprint) VALUES (?, ?, 0, 1, ?, ?) ON CONFLICT(pr, item) DO UPDATE SET pending = 1",
  ).run(pr, item, at, fingerprint);
};

/** Records an item handed to a worker once, at one round (a review of a head); an existing one is left alone. */
export const insertOnce = (db: Db, pr: string, item: string, at: number): void => {
  stmt(db, "INSERT INTO pr_items (pr, item, rounds, at) VALUES (?, ?, 1, ?) ON CONFLICT(pr, item) DO NOTHING").run(pr, item, at);
};

/** What became of an item; a null note keeps the one it had. */
export const dispose = (db: Db, pr: string, item: string, disposition: string, note: string | null, at: number): void => {
  stmt(
    db,
    "INSERT INTO pr_items (pr, item, disposition, note, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(pr, item) DO UPDATE SET disposition = excluded.disposition, note = COALESCE(excluded.note, note), at = excluded.at",
  ).run(pr, item, disposition, note, at);
};

/** Items with this fingerprint, other than `item`, that a worker ran a round on since `since`. */
export const priorRounds = (db: Db, pr: string, fingerprint: string, item: string, since: number): number =>
  (
    stmt(db, "SELECT COUNT(*) AS n FROM pr_items WHERE pr = ? AND fingerprint = ? AND item != ? AND rounds >= 1 AND at > ?").get(
      pr,
      fingerprint,
      item,
      since,
    ) as { n: number }
  ).n;

/** A PR's ledger: every item, oldest first. */
export const ledger = (db: Db, pr: string) =>
  stmt(db, "SELECT item, fingerprint, rounds, disposition, note FROM pr_items WHERE pr = ? ORDER BY at").all(pr) as Pick<
    PrItemRow,
    "item" | "fingerprint" | "rounds" | "disposition" | "note"
  >[];

/** Clears `disposition` from every item of `pr` that has it: they're work again. */
export const undispose = (db: Db, pr: string, disposition: string): void => {
  stmt(db, "UPDATE pr_items SET disposition = NULL WHERE pr = ? AND disposition = ?").run(pr, disposition);
};
