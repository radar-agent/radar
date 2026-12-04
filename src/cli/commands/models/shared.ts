// What the `radar models` verbs share: how a price and a context size read, and how a catalog change is said.
import type { CatalogOp } from "../../../harness/catalog.ts";
import { changeCatalog } from "../../../harness/models-view.ts";
import type { Ctx } from "../../context.ts";
import { out } from "../../output.ts";

export const MODELS_CONTEXT = { proc: "cli", console: "info" } as const;

export const money = (n: number | null | undefined) => (n == null ? "?" : n === 0 ? "free" : `$${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`);
export const k = (n: number | null) => (n == null ? "?" : n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}K`);

/** Applies `ops` to the catalog (src/harness/models-view.ts) and says what changed. */
export function change(c: Ctx, ops: CatalogOp[], said: string): number {
  changeCatalog(c, ops);
  return out(said);
}
