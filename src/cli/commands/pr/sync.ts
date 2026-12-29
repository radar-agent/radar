// `radar pr sync [--dry-run]`: read GitHub now (--dry-run: show what it would file, change nothing).

import type { Forge } from "../../../forge/forge.ts";
import { forgeFor } from "../../../forge/router.ts";
import { followPrs } from "../../../prs/follow.ts";
import { dryRunSync, prStatus } from "../../../prs/prs.ts";
import { type Args, bool } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import type { Ctx } from "../../context.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT } from "./shared.ts";

/** The command, with the forge to read given (a test passes a fake one). */
export function prSync(c: Ctx, a: Args, gh: Forge = forgeFor(c)): number {
  const pc = { db: c.db, home: c.home, cfg: c.cfg, log: c.log, gh, actor: c.actor };
  if (bool(a, "dry-run")) {
    const { report: r, prs } = dryRunSync(pc);
    const plan = prs
      .map(({ row, ticket: t }) => {
        const s = prStatus(row);
        return `${row.key.padEnd(28)} ${row.kind.padEnd(6)} ${s?.waiting ?? "unchanged"}${t ? `  → ticket ${t.id} (${t.status}) ${t.title.slice(0, 50)}` : ""}${s?.items.length ? `\n${s.items.map((i) => `      ${i.text.slice(0, 150)}`).join("\n")}` : ""}`;
      })
      .join("\n");
    return out(
      `Dry run: nothing was filed or changed.\n${plan}\n\nWould queue ${r.queued.length} for work and ${r.reviews.length} review(s); ${r.settled.length} ready for you; ${r.closed.length} closed.${r.rate ? ` GitHub budget: ${r.rate.remaining}/${r.rate.limit}.` : ""}`,
    );
  }
  const { asked, ...r } = followPrs(pc);
  return out(
    `Read ${r.read} PR(s) (${r.detailed} in full). Queued ${r.queued.length} for work, ${r.reviews.length} to review; ${r.settled.length} ready for you, ${r.closed.length} closed, ${r.escalated.length} escalated.${asked.length ? ` Requested your review on ${asked.join(", ")}.` : ""}${r.rate ? ` GitHub budget left this hour: ${r.rate.remaining}/${r.rate.limit}.` : ""}`,
  );
}

export default defineCommand({
  name: "pr sync",
  help: "radar pr sync [--dry-run]        read GitHub now (--dry-run: show what it would file, change nothing)",
  context: PR_CONTEXT,
  run: (c, a) => prSync(c, a),
});
