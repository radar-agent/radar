import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getPr } from "../../src/prs/prs.ts";
import { perform } from "../../src/resources/registry.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const status = (sim: { db: Parameters<typeof getPr>[0] }, n: number) =>
  JSON.parse(getPr(sim.db, `acme/app#${n}`)?.status ?? "{}") as {
    items: { kind: string; key: string; text: string }[];
    settled: boolean;
    waiting: string;
  };

/** Commits `files` on `branch` of the upstream repo, and returns the commit. */
function commit(dir: string, branch: string, files: Record<string, string>, remove: string[] = []): string {
  g(dir, "checkout", "-q", branch);
  for (const f of remove) g(dir, "rm", "-q", f);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  g(dir, "add", "-A");
  g(dir, "commit", "-qm", `change on ${branch}`);
  return g(dir, "rev-parse", "HEAD");
}

export default {
  id: "migration-out-of-order",
  incident:
    "2026-12-15: a PR adding a database migration showed 'approved and green: ready for you to merge' after main gained a " +
    "newer migration. The git host merged the two cleanly, so nothing said the PR's migration would now run out of order.",
  start: { start: "2026-12-15T10:00:00Z" },
  async run(sim) {
    const up = sim.w.upstream;
    commit(up, "main", { "db/migrations/0004_orders.sql": "create table orders();\n" });
    g(up, "checkout", "-q", "-b", "radar/rd-201");
    let head = commit(up, "radar/rd-201", { "db/migrations/0005_order_notes.sql": "alter table orders add notes text;\n" });
    perform({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log, actor: "human:sim" }, "repo", "patch", {
      id: "clone",
      input: { ordered_paths: ["db/migrations/"] },
    });
    const set = perform({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log, actor: "human:sim" }, "repo", "get", {
      id: "clone",
    });
    assert.deepEqual((set as Record<string, unknown>).ordered_paths, ["db/migrations"], "the setting shows with the repo");

    sim.pr(201, { headRef: "radar/rd-201", headSha: head, reviewDecision: "APPROVED" });
    sim.sync();
    assert.equal(status(sim, 201).waiting, "approved and green: ready for you to merge", "in order: ready");

    // Main gains a newer migration. The forge still says CLEAN, and nothing about the PR changes.
    commit(up, "main", { "db/migrations/0006_invoices.sql": "create table invoices();\n" });
    sim.advance("2m");
    sim.sync();
    assert.equal(status(sim, 201).settled, true, "the clone's copy of main is fetched again only every few minutes");
    sim.advance("4m");
    const r = sim.sync();
    const st = status(sim, 201);
    assert.notEqual(st.waiting, "approved and green: ready for you to merge", "not ready once its migration is out of order");
    assert.deepEqual(r.queued, ["acme/app#201"], "a conflict starts a round, as a conflict the git host sees does");
    const clash = st.items.find((i) => i.key.startsWith("clash:"));
    assert.ok(clash, "the round's brief carries it");
    assert.equal(clash.kind, "conflict");
    assert.match(clash.text, /db\/migrations\/0005_order_notes\.sql sorts before db\/migrations\/0006_invoices\.sql, which main has/);

    // The round renames it; the new head is in order again.
    head = commit(up, "radar/rd-201", { "db/migrations/0007_order_notes.sql": "alter table orders add notes text;\n" }, [
      "db/migrations/0005_order_notes.sql",
    ]);
    sim.pr(201, { headRef: "radar/rd-201", headSha: head, reviewDecision: "APPROVED", updatedAt: "2026-12-15T10:30:00Z" });
    sim.sync();
    assert.ok(!status(sim, 201).items.some((i) => i.key.startsWith("clash:")), "renamed: no conflict");
  },
} satisfies Incident;
