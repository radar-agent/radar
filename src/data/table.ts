// What every table adapter (src/data/tables/<table>.ts) is built from: a TypeBox row contract and plain CRUD over it.
// A row schema names every column (test/data-contract.test.ts holds it to `PRAGMA table_info`); JSON columns are typed
// as what they hold, parsed on read and serialised on write. Nothing validates at runtime. Anything beyond equality
// filters, a key and a patch is a named function in the table's module or a query module.

import type { SQLInputValue, StatementResultingChanges } from "node:sqlite";
import { type Static, type TObject, type TSchema, Type } from "typebox";
import { unwrapProse } from "../lib/prose.ts";
import { type Db, stmt } from "./db.ts";

/** A column that may be NULL. */
export const Nullable = <T extends TSchema>(t: T) => Type.Union([t, Type.Null()]);

export type Raw = Record<string, unknown>;

/** Equality filters: a value is `=`, an array is `IN (…)` (an empty one matches nothing), null is `IS NULL`. */
export type Where<R> = { [K in keyof R]?: R[K] | readonly NonNullable<R[K]>[] };
export type Order<R> = readonly (readonly [keyof R & string, "asc" | "desc"])[];
export type ListOptions<R> = { order?: Order<R>; limit?: number };

/** A row to insert: the columns that have no default and may not be NULL are required, the rest optional. */
export type InsertOf<R, Required extends keyof R> = Pick<R, Required> & Partial<Omit<R, Required>>;

export type Table<S extends TObject, K extends keyof Static<S> & string> = ReturnType<typeof defineTable<S, K>>;

export function defineTable<S extends TObject, K extends keyof Static<S> & string>(def: {
  name: string;
  row: S;
  key: readonly K[];
  json?: readonly (keyof Static<S> & string)[];
  /** Columns that hold prose a person reads (a brief, a note, a message): each write keeps one line per paragraph
   *  (unwrapProse), whoever wrote it, so no reader sees a line break in the middle of a sentence. */
  prose?: readonly (keyof Static<S> & string)[];
}) {
  type R = Static<S>;
  const { name, row, key } = def;
  const columns = Object.keys(row.properties);
  const known = new Set(columns);
  const json = new Set<string>(def.json ?? []);
  const prose = new Set<string>(def.prose ?? []);
  const col = (c: string): string => {
    if (!known.has(c)) throw new Error(`${name} has no column ${c}`);
    return c;
  };

  const decode = (raw: Raw): R => {
    if (json.size === 0) return raw as R;
    const out: Raw = { ...raw };
    for (const c of json) {
      const v = out[c];
      if (typeof v === "string") out[c] = JSON.parse(v);
    }
    return out as R;
  };
  const value = (c: string, v: unknown): SQLInputValue =>
    json.has(c) && v !== null && v !== undefined ? JSON.stringify(v) : (v as SQLInputValue);
  /** A value as it's written (an insert or a patch, never a filter). */
  const written = (c: string, v: unknown): SQLInputValue => (prose.has(c) && typeof v === "string" ? unwrapProse(v) : value(c, v));

  const where = (w: Raw): [string, SQLInputValue[]] => {
    const parts: string[] = [];
    const args: SQLInputValue[] = [];
    for (const [c, v] of Object.entries(w)) {
      if (v === undefined) continue;
      col(c);
      if (v === null) parts.push(`${c} IS NULL`);
      else if (Array.isArray(v)) {
        if (!v.length) parts.push("0");
        else {
          parts.push(`${c} IN (${v.map(() => "?").join(",")})`);
          args.push(...v.map((x) => value(c, x)));
        }
      } else {
        parts.push(`${c} = ?`);
        args.push(value(c, v));
      }
    }
    return [parts.length ? ` WHERE ${parts.join(" AND ")}` : "", args];
  };
  /** WHERE on the whole key, every column bound with `=` as `WHERE id = ?` binds it: an undefined or null key part
   *  matches no row (never every row). */
  const byKey = (k: Pick<R, K>): [string, SQLInputValue[]] => {
    if (!key.length) throw new Error(`${name} has no key: use a filter`);
    return [` WHERE ${key.map((c) => `${c} = ?`).join(" AND ")}`, key.map((c) => ((k as Raw)[c] ?? null) as SQLInputValue)];
  };

  return {
    name,
    row,
    key,
    columns,
    json: [...json],
    decode,
    /** One row by its key, or undefined. */
    get(db: Db, k: Pick<R, K>): R | undefined {
      const [w, args] = byKey(k);
      const r = stmt(db, `SELECT * FROM ${name}${w}`).get(...args) as Raw | undefined;
      return r ? decode(r) : undefined;
    },
    /** One row matching `w` (the first, by `order` when given), or undefined. */
    find(db: Db, w: Where<R>, o: { order?: Order<R> } = {}): R | undefined {
      const [ws, args] = where(w as Raw);
      const order = o.order?.length ? ` ORDER BY ${o.order.map(([c, d]) => `${col(c)} ${d === "desc" ? "DESC" : "ASC"}`).join(", ")}` : "";
      const r = stmt(db, `SELECT * FROM ${name}${ws}${order} LIMIT 1`).get(...args) as Raw | undefined;
      return r ? decode(r) : undefined;
    },
    /** Rows matching `w`, in `order`, at most `limit`. */
    list(db: Db, w: Where<R> = {}, o: ListOptions<R> = {}): R[] {
      const [ws, args] = where(w as Raw);
      const order = o.order?.length ? ` ORDER BY ${o.order.map(([c, d]) => `${col(c)} ${d === "desc" ? "DESC" : "ASC"}`).join(", ")}` : "";
      const limit = o.limit !== undefined ? ` LIMIT ${Math.trunc(o.limit)}` : "";
      return (stmt(db, `SELECT * FROM ${name}${ws}${order}${limit}`).all(...args) as Raw[]).map(decode);
    },
    count(db: Db, w: Where<R> = {}): number {
      const [ws, args] = where(w as Raw);
      return (stmt(db, `SELECT COUNT(*) AS n FROM ${name}${ws}`).get(...args) as { n: number }).n;
    },
    exists(db: Db, w: Where<R>): boolean {
      const [ws, args] = where(w as Raw);
      return stmt(db, `SELECT 1 FROM ${name}${ws} LIMIT 1`).get(...args) !== undefined;
    },
    /** Inserts the row's defined columns. `or` picks the conflict clause (INSERT OR IGNORE / REPLACE). */
    insert(db: Db, r: Partial<R>, o: { or?: "ignore" | "replace" } = {}): StatementResultingChanges {
      const cols = Object.keys(r).filter((c) => (r as Raw)[c] !== undefined);
      const verb = o.or === "ignore" ? "INSERT OR IGNORE" : o.or === "replace" ? "INSERT OR REPLACE" : "INSERT";
      return stmt(db, `${verb} INTO ${name} (${cols.map(col).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(
        ...cols.map((c) => written(c, (r as Raw)[c])),
      );
    },
    /** Sets the patch's defined columns on the row with this key; the number of rows changed. */
    patch(db: Db, k: Pick<R, K>, p: Partial<R>): number {
      return setWhere(db, byKey(k), p);
    },
    /** Sets the patch's defined columns on every row matching `w` (a conditional update: `{ id, status: "in_progress" }`). */
    patchWhere(db: Db, w: Where<R>, p: Partial<R>): number {
      const filter = where(w as Raw);
      if (!filter[0]) throw new Error(`refusing to update every row of ${name}: give a filter`);
      return setWhere(db, filter, p);
    },
    remove(db: Db, k: Pick<R, K>): number {
      const [w, args] = byKey(k);
      return Number(stmt(db, `DELETE FROM ${name}${w}`).run(...args).changes);
    },
    removeWhere(db: Db, w: Where<R>): number {
      const [ws, args] = where(w as Raw);
      if (!ws) throw new Error(`refusing to delete every row of ${name}: give a filter`);
      return Number(stmt(db, `DELETE FROM ${name}${ws}`).run(...args).changes);
    },
  };

  function setWhere(db: Db, [ws, args]: [string, SQLInputValue[]], p: Partial<R>): number {
    const cols = Object.keys(p).filter((c) => (p as Raw)[c] !== undefined);
    if (!cols.length) return 0;
    const sql = `UPDATE ${name} SET ${cols.map((c) => `${col(c)} = ?`).join(", ")}${ws}`;
    return Number(stmt(db, sql).run(...cols.map((c) => written(c, (p as Raw)[c])), ...args).changes);
  }
}
