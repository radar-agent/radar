// Edits: the strongest signal of how you want things. Each one is what an agent produced and what you turned it into,
// with where a lesson from it should apply (a repo, a voice, everything). They come from finishing a draft you edited,
// from pasting an edit back (`radar voice tune`, `radar create edit`), and from your changes to a code ticket's branch
// after its worker handed it back. The sleep pass mines them for candidate rules.

import { type Actor, type Db, event, tx } from "../data/db.ts";
import * as edits from "../data/tables/edits.ts";
import { newId } from "../lib/ids.ts";
import { nowMs } from "../lib/time.ts";
import { MemoryError } from "../memory/notes.ts";
import { validScope } from "../memory/rules.ts";

export type Edit = {
  id: string;
  domain: string;
  scope: string;
  context: string | null;
  before: string;
  after: string;
  created_by: string;
  created_at: number;
  processed_at: number | null;
};

export function getEdit(db: Db, id: string): Edit | null {
  return edits.get(db, id) ?? null;
}

export function listEdits(db: Db, o: { unprocessed?: boolean; scope?: string; limit?: number } = {}): Edit[] {
  return edits.list(
    db,
    { processed_at: o.unprocessed ? null : undefined, scope: o.scope || undefined },
    { order: [["created_at", "desc"]], limit: o.limit ?? 500 },
  );
}

export type NewEdit = { domain: string; scope?: string; context?: string | null; before: string; after: string };

export function recordEdit(db: Db, actor: Actor, e: NewEdit): Edit | null {
  if (!/^[a-z][a-z0-9_-]*$/.test(e.domain)) throw new MemoryError(`domain ${e.domain}: code, comms, docs…`);
  const scope = e.scope ?? "global";
  if (!validScope(scope)) throw new MemoryError(`bad scope ${scope}`);
  if (typeof e.before !== "string" || typeof e.after !== "string") throw new MemoryError("an edit needs before and after text");
  if (e.before.trim() === e.after.trim()) return null; // nothing changed: nothing to learn
  return tx(db, () => {
    const id = newId("ed", (x) => Boolean(getEdit(db, x)));
    edits.insert(db, {
      id,
      domain: e.domain,
      scope,
      context: e.context ?? null,
      before: e.before,
      after: e.after,
      created_by: actor,
      created_at: nowMs(),
    });
    event(db, actor, "edit_recorded", null, { edit: id, domain: e.domain, scope, context: e.context });
    return getEdit(db, id) as Edit;
  });
}

export function deleteEdit(db: Db, actor: Actor, id: string): Edit {
  const e = getEdit(db, id);
  if (!e) throw new MemoryError(`no edit ${id}`);
  edits.remove(db, id);
  event(db, actor, "edit_deleted", null, { edit: id });
  return e;
}

/** A compact line diff for prompts: removed lines with -, added with +, unchanged context trimmed. */
export function lineDiff(before: string, after: string, context = 1): string {
  const a = before.split("\n");
  const b = after.split("\n");
  // LCS table (small texts only: edits are drafts and diffs, not whole repos).
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) return `- ${before.slice(0, 2000)}\n+ ${after.slice(0, 2000)}`;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      (dp[i] as number[])[j] =
        a[i] === b[j]
          ? ((dp[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((dp[i + 1] as number[])[j] as number, (dp[i] as number[])[j + 1] as number);
  const ops: [" " | "-" | "+", string][] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      ops.push([" ", a[i++] as string]);
      j++;
    } else if (i < n && (j >= m || ((dp[i + 1] as number[])[j] as number) >= ((dp[i] as number[])[j + 1] as number)))
      ops.push(["-", a[i++] as string]);
    else ops.push(["+", b[j++] as string]);
  }
  const keep = ops.map((o, k) => o[0] !== " " || ops.slice(Math.max(0, k - context), k + context + 1).some((x) => x[0] !== " "));
  const out: string[] = [];
  ops.forEach((o, k) => {
    if (keep[k]) out.push(`${o[0]} ${o[1]}`);
    else if (out.at(-1) !== "  …") out.push("  …");
  });
  return out.join("\n");
}

/** Edit distance between two texts, in words, normalised to 0..1: the measure of how much you had to change. */
export function editRatio(before: string, after: string): number {
  const a = before.split(/\s+/).filter(Boolean);
  const b = after.split(/\s+/).filter(Boolean);
  if (!a.length && !b.length) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, k) => k);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return Math.round(((prev[b.length] as number) / Math.max(a.length, b.length)) * 1000) / 1000;
}
