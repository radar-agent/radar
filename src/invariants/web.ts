// The invariants module in the web UI: broken invariants on Home's broken list, and acknowledging them.
import { invariantsBrokenSince } from "../data/queries/invariants.ts";
import { isPerson } from "../lib/actor.ts";
import type { Ctx } from "../resources/registry.ts";
import type { Broken } from "../ui/home.ts";
import { HttpError, type UiRoute } from "../ui/routes.ts";
import { AckError, acknowledgeInvariants, acksThrough, PERSON_ONLY } from "./acks.ts";

/** Each invariant broken in the last week, once, at its latest break, unless the person acknowledged it that far. */
export function brokenInvariants(c: Ctx, now: number): Broken[] {
  const acked = acksThrough(c.db);
  const named = new Set<string>();
  const out: Broken[] = [];
  for (const e of invariantsBrokenSince(c.db, now - 7 * 86_400_000)) {
    const p = JSON.parse(e.payload) as { invariant?: string; what?: string };
    const k = p.invariant ?? "?";
    if (named.has(k) || e.at <= (acked.get(k) ?? -1)) continue;
    named.add(k);
    out.push({
      kind: "invariant",
      invariant: k,
      text: `Radar broke one of its own rules (${k}): ${String(p.what ?? "").split("\n")[0]}`,
      href: "#/activity",
      at: e.at,
      until: null,
    });
  }
  return out;
}

/** `POST /api/invariants/ack`: `{ invariant, through? }` (through: the break the page showed) or `{ all: true }`. The
 *  person's only. */
export const ackRoute: UiRoute = {
  method: "POST",
  path: "/api/invariants/ack",
  handle: async ({ c, actor, body }) => {
    if (!isPerson(actor)) throw new HttpError(403, PERSON_ONLY);
    const b = await body();
    const invariant = typeof b.invariant === "string" ? b.invariant.trim() : "";
    if (!b.all && !invariant) throw new HttpError(400, "name an invariant, or all");
    const through = typeof b.through === "number" ? b.through : undefined;
    try {
      const acked = acknowledgeInvariants(c.db, actor, b.all ? "all" : [{ invariant, ...(through !== undefined ? { through } : {}) }]);
      return {
        acknowledged: acked,
        message: acked.length ? `Acknowledged ${acked.map((a) => a.invariant).join(", ")}` : "Already acknowledged",
      };
    } catch (e) {
      if (e instanceof AckError) throw new HttpError(400, e.message);
      throw e;
    }
  },
};
