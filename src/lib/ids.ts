import { randomBytes } from "node:crypto";
import { parseWhen } from "./time.ts";

/** `<prefix>-xxxxxx` (base36), retried until `taken` says it's free. */
export function newId(prefix: string, taken: (id: string) => boolean): string {
  for (;;) {
    const id = `${prefix}-${randomBytes(4).readUInt32BE(0).toString(36).padStart(6, "0").slice(-6)}`;
    if (!taken(id)) return id;
  }
}

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "note";

/** Parses a date given as ms, an ISO date or "YYYY-MM-DD"; null for null/undefined. Throws on junk. */
export function toMs(v: unknown, what = "date"): number | null {
  return parseWhen(v, what);
}
