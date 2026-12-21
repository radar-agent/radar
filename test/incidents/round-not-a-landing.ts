import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runWorker, startInfo } from "../../src/conductor/worker-api.ts";
import type { PrSnap } from "../../src/forge/forge.ts";
import { leadEvents } from "../../src/lead/wake.ts";
import { landTicket } from "../../src/pool/land.ts";
import { updateRepo } from "../../src/pool/pool.ts";
import { patchTicket, setStatus } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

// A PR's round works the PR's own branch: there's nothing to land. Whoever runs it (a rebase script or a model) and
// whoever the ticket is assigned to, the lead never hears it couldn't land; a script that fails on a conflict is news.

const HEAD = "radar/back-link";
const LABEL = "radar/back-label";
const REBASE = ["git fetch -q origin", "git rebase -q origin/main || { git rebase --abort; exit 1; }"];

/** `radar` on the PATH a script's commands see, run from this checkout against the sim's home. */
function radarOnPath(sim: Sim): () => void {
  const saved = { PATH: process.env.PATH, RADAR_HOME: process.env.RADAR_HOME };
  const bin = mkdtempSync(join(tmpdir(), "radar-bin-"));
  writeFileSync(
    join(bin, "radar"),
    `#!/bin/sh\nexec "${process.execPath}" "${resolve(import.meta.dirname, "../../src/cli/main.ts")}" "$@"\n`,
  );
  chmodSync(join(bin, "radar"), 0o755);
  process.env.PATH = `${bin}:${saved.PATH}`;
  process.env.RADAR_HOME = sim.w.home.root;
  return () => {
    process.env.PATH = saved.PATH;
    if (saved.RADAR_HOME === undefined) delete process.env.RADAR_HOME;
    else process.env.RADAR_HOME = saved.RADAR_HOME;
  };
}

/** A commit on `branch` of the upstream repo, as someone else pushing it. */
function upstreamCommit(sim: Sim, branch: string, file: string, text: string, msg: string) {
  g(sim.w.upstream, "checkout", "-q", branch);
  writeFileSync(join(sim.w.upstream, file), text);
  g(sim.w.upstream, "add", "-A");
  g(sim.w.upstream, "commit", "-qm", msg);
  g(sim.w.upstream, "checkout", "-q", "main");
}

export default {
  id: "round-not-a-landing",
  incident:
    "2026-12-14: PR rounds run by a rebase script (and by the model after it) were reported to the lead as passed review but couldn't land locally, about ten times an hour; a round whose rebase hit a conflict said nothing.",
  start: { start: new Date().toISOString() },
  async run(sim) {
    const restore = radarOnPath(sim);
    // A script runs with the agent's environment, which drops the tests' GIT_* identity: give the repo its own.
    g(sim.w.clone, "config", "user.name", "t");
    g(sim.w.clone, "config", "user.email", "t@t");
    try {
      mkdirSync(sim.w.home.roles, { recursive: true });
      writeFileSync(
        join(sim.w.home.roles, "rebase.md"),
        `---\ndescription: Rebases a PR's branch onto its base\nscript: true\ntools: [bash, read]\n---\n${REBASE.join("\n")}\n`,
      );
      // Two PRs of Radar's, each one commit past main, on the remote and here.
      const prs: [string, string, string, string][] = [
        [HEAD, "back.ts", "export const back = () => history.back();\n", "fix(nav): send Back to the record's list"],
        [LABEL, "label.ts", "export const label = 'Back';\n", "fix(nav): name the Back link"],
      ];
      for (const [branch, file, text, msg] of prs) {
        g(sim.w.upstream, "checkout", "-q", "-b", branch, "main");
        writeFileSync(join(sim.w.upstream, file), text);
        g(sim.w.upstream, "add", "-A");
        g(sim.w.upstream, "commit", "-qm", msg);
        g(sim.w.upstream, "checkout", "-q", "main");
        g(sim.w.clone, "fetch", "-q", "origin");
        g(sim.w.clone, "branch", "-q", branch, `origin/${branch}`);
      }
      const read = (n: number, head: string, sha: string, o: Partial<PrSnap> = {}) =>
        sim.pr(n, { headRef: head, headSha: sha, changedFiles: 1, updatedAt: new Date(sim.now()).toISOString(), ...o });
      const conflicting = { mergeable: "CONFLICTING", mergeState: "DIRTY" } as const;
      const couldntLand = (id: string, after: number) =>
        leadEvents(sim.db, after).items.filter((i) => i.text.includes(id) && /couldn't land|radar trunk land/.test(i.text));

      // Round 1: main moved and the PR conflicts; the rebase script runs the round, and hands back.
      upstreamCommit(sim, "main", "README.md", "hi, again\n", "docs: readme");
      read(7, HEAD, "aaa111", conflicting);
      assert.deepEqual(sim.sync().queued, ["acme/app#7"]);
      const id = sim.prTicket(7) as string;
      assert.equal(sim.get(id).base, HEAD, "the round works the PR's own branch");
      patchTicket(sim.db, "agent:lead", id, { role: "rebase" });
      assert.deepEqual(await sim.tick(), [id]);
      assert.equal(await runWorker(sim.wc, id, sim.get(id).claim_epoch), 0, "the script rebased and handed back");
      assert.equal(sim.get(id).status, "in_progress", "handed back: its run follows the PR");
      assert.equal(sim.get(id).claimed_by, null);
      assert.deepEqual(couldntLand(id, 0), []);
      // The lead reads the hand-back, takes the ticket and closes it.
      patchTicket(sim.db, "agent:lead", id, { assignee: "lead" });
      setStatus(sim.db, "agent:lead", id, "done", { reason: "Rebase ran" });
      let seen = leadEvents(sim.db, 0).last;

      // Round 2: a failing check. The script ran last, so the stage's own role (a model) takes it, and hands back.
      sim.advance("10m");
      read(7, HEAD, "bbb222", { checks: [{ name: "test", state: "fail", url: null }] });
      assert.deepEqual(sim.sync().queued, ["acme/app#7"]);
      assert.deepEqual(await sim.nextStart(), [id]);
      sim.end(id, { done: true });
      assert.equal(sim.get(id).status, "in_progress", "handed back: its run follows the PR");
      assert.deepEqual(couldntLand(id, seen), [], "a model's round is no landing");
      assert.ok(
        leadEvents(sim.db, seen).items.some((i) => i.text.includes(id) && /handed back its round/.test(i.text)),
        "the lead hears the round is in",
      );
      seen = leadEvents(sim.db, seen).last;
      setStatus(sim.db, "agent:lead", id, "done", { reason: "Check fixed" });

      // Round 3: main moved again; the script rebases cleanly.
      upstreamCommit(sim, "main", "CHANGELOG.md", "# Changes\n", "docs: changelog");
      sim.advance("10m");
      read(7, HEAD, "ccc333", conflicting);
      assert.deepEqual(sim.sync().queued, ["acme/app#7"]);
      assert.deepEqual(await sim.nextStart(), [id]);
      assert.equal(await runWorker(sim.wc, id, sim.get(id).claim_epoch), 0);
      assert.equal(sim.get(id).status, "in_progress", "handed back: its run follows the PR");
      assert.deepEqual(couldntLand(id, seen), [], "the script's round is no landing");
      assert.equal(sim.count("land_failed"), 0, "nothing tried to land it");
      seen = leadEvents(sim.db, seen).last;

      // Another PR: someone changed the same line on main, so its rebase conflicts. The lead hears that, clearly.
      upstreamCommit(sim, "main", "label.ts", "export const label = 'Go back';\n", "fix(nav): longer Back label");
      sim.advance("10m");
      read(8, LABEL, "eee555", conflicting);
      assert.deepEqual(sim.sync().queued, ["acme/app#8"]);
      const other = sim.prTicket(8) as string;
      patchTicket(sim.db, "agent:lead", other, { role: "rebase" });
      assert.deepEqual(await sim.nextStart(), [other]);
      assert.notEqual(await runWorker(sim.wc, other, sim.get(other).claim_epoch), 0, "the rebase stopped on the conflict");
      assert.ok(sim.queued(other), "the next role in line takes the round");
      const news = leadEvents(sim.db, seen).items.filter((i) => i.text.includes(other));
      assert.ok(
        news.some((i) => /rebase script failed/.test(i.text) && /git rebase/.test(i.text)),
        `the lead hears the script failed, and on what: ${JSON.stringify(news.map((i) => i.text))}`,
      );
      assert.deepEqual(couldntLand(other, seen), []);

      // In a repo whose own work lands on a local trunk, a PR's round is still the PR's: never a local landing.
      updateRepo(sim.w.pc, "clone", { land: "local" });
      assert.throws(() => landTicket(sim.db, "agent:lead", other), /lands as a pull request \(its own branch/, "radar land refuses it");
      assert.deepEqual(await sim.nextStart(), [other]);
      const info = startInfo(sim.wc, other, sim.get(other).claim_epoch, {
        cwd: sim.w.clone,
        inSlot: true,
        draftPath: join(sim.w.dir, "round.pr.md"),
      });
      assert.doesNotMatch(`${info.system}\n${info.prompt}`, /This work lands locally/, "its worker isn't told its work is never pushed");
    } finally {
      restore();
    }
  },
} satisfies Incident;
