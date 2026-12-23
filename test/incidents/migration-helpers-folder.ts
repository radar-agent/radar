import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { outOfOrder } from "../../src/ordered/ordered.ts";
import { getPr } from "../../src/prs/prs.ts";
import { perform } from "../../src/resources/registry.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const status = (sim: { db: Parameters<typeof getPr>[0] }, n: number) =>
  JSON.parse(getPr(sim.db, `acme/app#${n}`)?.status ?? "{}") as { items: { kind: string; key: string; text: string }[]; waiting: string };

function commit(dir: string, branch: string, files: Record<string, string>): string {
  g(dir, "checkout", "-q", branch);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  g(dir, "add", "-A");
  g(dir, "commit", "-qm", `change on ${branch}`);
  return g(dir, "rev-parse", "HEAD");
}

export default {
  id: "migration-helpers-folder",
  incident:
    "2026-12-22: a PR adding three migrations, each newer than every migration on main, was flagged as out of order and " +
    "sent back for a round. The migrations folder also held a helpers folder, utils, and every timestamped name sorts " +
    "before it, so every PR that added a migration looked out of order.",
  start: { start: "2026-12-22T10:00:00Z" },
  async run(sim) {
    const up = sim.w.upstream;
    commit(up, "main", {
      "src/migrations/20261130080000_orders.ts": "export const up = 'create table orders';\n",
      "src/migrations/utils/triggers.ts": "export const onUpdate = '';\n",
      "src/migrations/temp/scratch.ts": "\n",
      "src/migrations/seed.sql": "\n",
      "src/migrations/README.md": "How to write a migration.\n",
    });
    g(up, "checkout", "-q", "-b", "radar/rd-301");
    const head = commit(up, "radar/rd-301", {
      "src/migrations/20261215093000_order_notes.ts": "export const up = 'alter table orders add notes';\n",
      "src/migrations/20261215094500_order_tags.ts": "export const up = 'alter table orders add tags';\n",
    });
    perform({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log, actor: "human:sim" }, "repo", "patch", {
      id: "clone",
      input: { ordered_paths: ["src/migrations"] },
    });

    sim.pr(301, { headRef: "radar/rd-301", headSha: head, reviewDecision: "APPROVED" });
    const r = sim.sync();
    const st = status(sim, 301);
    assert.ok(!st.items.some((i) => i.key.startsWith("clash:")), "newer than every migration on main: no clash with its helpers");
    assert.equal(st.waiting, "approved and green: ready for you to merge");
    assert.deepEqual(r.queued, [], "no round for a clash that isn't there");

    // Only numbered entries take part, each against entries named the same way.
    assert.deepEqual(outOfOrder(["20261221_b.sql"], ["20261222_a.sql", "utils", "README.md"]), [
      { entry: "20261221_b.sql", after: "20261222_a.sql" },
    ]);
    assert.deepEqual(outOfOrder(["V12__tags.sql"], ["V11__notes.sql", "V2__orders.sql", "0099_other.sql"]), []);
    assert.deepEqual(outOfOrder(["0005_b.sql"], ["0006_a.sql", "V9__x.sql"]), [{ entry: "0005_b.sql", after: "0006_a.sql" }]);
    assert.deepEqual(outOfOrder(["helpers"], ["0006_a.sql"]), [], "an unnumbered entry has no place in the order");
  },
} satisfies Incident;
