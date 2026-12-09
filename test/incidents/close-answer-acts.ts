import assert from "node:assert/strict";
import { answerAsk, listAsks } from "../../src/inbox/asks.ts";
import { getPr } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const lint = { name: "lint", state: "fail" as const, url: null };

export default {
  id: "close-answer-acts",
  incident:
    '2026-12-08: the person picked "Close it (Radar closes the PR and its ticket)" on a superseded PR; nothing closed ' +
    "it, the news said the ticket was still done, and the lead had to run radar pr close itself.",
  start: { start: "2026-12-08T08:00:00Z" },
  async run(sim) {
    const key = "acme/app#180";
    sim.pr(180, { checks: [lint], changedFiles: 2 });
    sim.sync();
    const t = sim.prTicket(180) as string;
    sim.work(t);
    sim.advance("10m");
    sim.pr(180, { checks: [lint], changedFiles: 0, headSha: "ccc333", updatedAt: "2026-12-08T08:10:00Z" });
    sim.sync();
    const ask = listAsks(sim.db).find((a) => a.status === "open" && a.context.some((r) => r.startsWith(`pr-close:${key}|`)));
    assert.ok(ask, "Radar asks whether to close it");

    answerAsk(sim.db, "human:me", ask.id, { choice: 0 }, { gh: sim.gh });
    sim.advance("1m");
    sim.sync();
    assert.equal(getPr(sim.db, key)?.state, "CLOSED", "the answer closes the PR");
    assert.equal(sim.gh.closed.length, 1);
    assert.equal(sim.get(t).status, "cancelled", "and its ticket, as any closed PR's");
    sim.advance("1m");
    sim.sync();
    assert.equal(sim.gh.closed.length, 1, "once");
  },
} satisfies Incident;
