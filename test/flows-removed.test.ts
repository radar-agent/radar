// Without the flows module nothing runs the development loop (docs/ARCHITECTURE.md, "Core and modules"): an agent's
// hand-back waits in review, marked unchecked, with nothing pushed or landed; a followed PR is only read, with no
// ticket made and no round queued; and Radar says so.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { handBack } from "../src/conductor/handback.ts";
import { LocalWorkerApi } from "../src/conductor/worker-api.ts";
import { eventsOf } from "../src/data/queries/tickets.ts";
import { NO_USAGE } from "../src/harness/harness.ts";
import { loadModules } from "../src/lib/modules.ts";
import { slotOfTicket } from "../src/pool/pool.ts";
import { getPr } from "../src/prs/prs.ts";
import { prStatus } from "../src/prs/row.ts";
import { loopRuns } from "../src/tasks/loop.ts";
import { patchTicket } from "../src/tasks/tickets.ts";
import { g } from "./helpers.ts";
import { Sim } from "./sim.ts";

const TRUNK = "radar/shop--trunk";
loadModules(MODULES.filter((m) => m.id !== "flows"));
after(() => loadModules(MODULES));

test("without the flows module a hand-back waits in review unchecked, and a followed PR is only read", async () => {
  const s = new Sim({ start: "2026-12-21T09:00:00Z", maxWorkers: 1 });
  try {
    assert.equal(loopRuns(), false, "nothing runs the development loop");
    g(s.w.clone, "branch", TRUNK, "main");
    const t = s.ticket("Cart: total an empty cart as zero");
    patchTicket(s.db, "human:sim", t.id, { land: "local", base: TRUNK });
    assert.deepEqual(await s.tick(), [t.id], "work still starts");

    const slot = slotOfTicket(s.db, t.id);
    assert.ok(slot);
    writeFileSync(join(slot.path, "cart.ts"), "export const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);\n");
    g(slot.path, "add", ".");
    g(slot.path, "commit", "-qm", "fix(cart): total an empty cart as zero");
    const epoch = s.get(t.id).claim_epoch;
    const r = handBack({ ...s.wc, actor: `agent:worker-${t.id}` }, t.id, {
      to: "review",
      outcome: null,
      own: true,
      epoch,
      remote: null,
      remoteFiles: [],
      handoff: "Totals an empty cart as zero.",
    });
    assert.equal(r.done, "pending");
    const api = new LocalWorkerApi(s.wc, t.id, epoch);
    const end = {
      code: 0,
      why: "",
      harnessError: "",
      stopped: null,
      lastWords: "",
      steps: [],
      usage: NO_USAGE,
      model: null,
      ms: 600_000,
      cwd: slot.path,
    };
    const { quick } = await api.ended(end);
    await api.finish({ ...end, quick });

    assert.equal(s.get(t.id).status, "review", "waits for the person");
    assert.match(s.get(t.id).handoff ?? "", /## Not checked, reviewed or delivered\nNothing runs the development loop/);
    assert.ok(eventsOf(s.db, t.id, 1000).some((e) => e.kind === "loop_unsettled"));
    assert.doesNotMatch(g(s.w.clone, "log", "-1", "--format=%s", TRUNK), /empty cart/, "nothing landed");

    s.pr(300, { checks: [{ name: "lint", state: "fail", url: null }], changedFiles: 2 });
    assert.deepEqual(s.sync().queued, [], "no round");
    const row = getPr(s.db, "acme/app#300");
    assert.equal(row?.ticket ?? null, null, "no ticket made for it");
    assert.match(prStatus(row as NonNullable<typeof row>)?.waiting ?? "", /nothing runs the development loop, so no round starts/);
  } finally {
    s.close();
  }
});
