import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { listAsks } from "../../src/inbox/asks.ts";
import { getPr } from "../../src/prs/prs.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const lint = { name: "lint", state: "fail" as const, url: null };
const HEAD = "radar/rd-220";

export default {
  id: "superseded-test-merge",
  incident:
    "A PR's change reached main through another PR. Its rounds kept rebasing and fixing lint on a branch that added " +
    "nothing, because the worker handed back plainly and nothing checked whether the PR still changed anything.",
  start: { start: "2026-12-06T16:00:00Z" },
  async run(sim) {
    // On the remote: the PR's branch adds a file, and main gets the same file from another PR.
    const up = sim.w.upstream;
    g(up, "checkout", "-q", "-b", HEAD);
    writeFileSync(join(up, "limits.ts"), "export const LIMIT = 10;\n");
    g(up, "add", "-A");
    g(up, "commit", "-qm", "feat: a limit");
    g(up, "checkout", "-q", "main");
    writeFileSync(join(up, "limits.ts"), "export const LIMIT = 10;\n");
    g(up, "add", "-A");
    g(up, "commit", "-qm", "feat: a limit (via another PR)");
    g(sim.w.clone, "fetch", "-q", "origin");
    g(sim.w.clone, "branch", HEAD, `origin/${HEAD}`);

    const key = "acme/app#220";
    sim.pr(220, { headRef: HEAD, checks: [lint], changedFiles: 1 });
    assert.deepEqual(sim.sync().queued, [key]);
    const t = sim.prTicket(220) as string;
    assert.match(sim.get(t).brief, /superseded by <PR number or commit sha>/, "the brief says how to report it");
    assert.deepEqual(await sim.nextStart(), [t], "the round starts in a checkout of the PR's branch");

    // The worker fixes nothing and hands back plainly; the test-merge in its checkout finds the PR adds nothing.
    const r = sim.handBack(t, { handoff: "Re-ran lint locally; it passes on this branch." });
    assert.equal(r.done, "finished");
    const asks = listAsks(sim.db).filter((a) => a.status === "open" && a.context.some((x) => x.startsWith(`pr-close:${key}|`)));
    assert.equal(asks.length, 1, "one ask to close it");
    assert.equal(sim.count("pr_superseded"), 1);
    assert.equal(getPr(sim.db, key)?.shepherd, 1, "shepherding stays on");

    // CI still fails on it: no round while the ask is open, and no second ask.
    for (const m of ["16:10", "16:20"]) {
      sim.advance("10m");
      sim.pr(220, { headRef: HEAD, checks: [lint], changedFiles: 1, updatedAt: `2026-12-06T${m}:00Z` });
      assert.deepEqual(sim.sync().queued, [], "no round while the person decides");
      assert.deepEqual(await sim.tick(), [], "nothing starts");
    }
    assert.match(getPr(sim.db, key)?.status ?? "", /waiting on you: close it\?/);
    assert.equal(listAsks(sim.db).filter((a) => a.context.some((x) => x.startsWith(`pr-close:${key}|`))).length, 1);
  },
} satisfies Incident;
