// Experiments on versions of a role (src/evals/experiments.ts, versions.ts, tuning.ts), driven through the real
// conductor by the simulator: a change to a role put on trial runs some of its real work as a version of the role, the
// arms are compared measure by measure, a win changes the role itself through the role editor with what got better and
// what got worse, the watch undoes it field by field when it doesn't hold up, and the record stays on the role.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { compile } from "../src/context/compile.ts";
import { event } from "../src/data/db.ts";
import { setLevel } from "../src/evals/controls.ts";
import {
  type ArmStats,
  chance,
  compare,
  MIN_JUDGED,
  roleTrial,
  settleExperiments,
  TUNER,
  tryRole,
  verdict,
} from "../src/evals/experiments.ts";
import { historyLine, historyText, roleTried } from "../src/evals/history.ts";
import { listImprovements } from "../src/evals/improve.ts";
import { TUNE_MIN_JUDGED, tuneRoles } from "../src/evals/tuning.ts";
import { hookEnv } from "../src/harness/kit.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { patchConfig } from "../src/lib/config.ts";
import { loadModules } from "../src/lib/modules.ts";
import { nowMs } from "../src/lib/time.ts";
import { roleInfo, setRole } from "../src/roles/edit.ts";
import { loadRole } from "../src/roles/roles.ts";
import { getTicket, patchTicket } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const OPUS = "claude/subscription/opus";
const ME = "human:sam";
const RULE = "Before handing back, run the tests the change touches and say which you ran.";
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
  chance.draw = Math.random;
  loadModules(MODULES);
});

const variantOf = (s: Sim, id: string) =>
  (s.db.prepare("SELECT variant FROM workers WHERE ticket = ? ORDER BY epoch DESC").get(id) as { variant: string | null } | undefined)
    ?.variant ?? null;

/** One docs ticket, started by the conductor, run for `minutes`, reviewed with `findings` issues, then handed back (or
 *  failed). Returns its id. */
async function docs(s: Sim, o: { minutes: number; findings?: number; fail?: boolean }): Promise<string> {
  const t = s.ticket(`docs: page ${nowMs()}`);
  patchTicket(s.db, ME, t.id, { labels: ["docs"] });
  assert.deepEqual(await s.tick(), [t.id]);
  s.advance(`${o.minutes}m`);
  if (o.findings !== undefined) event(s.db, "agent:reviewer", "reviewed", t.id, { source: "gate", verdict: "changes", issues: o.findings });
  s.end(t.id, o.fail ? { exit: 1, why: "tests failed", ms: o.minutes * 60_000 } : { done: true });
  if (o.fail) s.cancel(t.id);
  s.advance("1m");
  return t.id;
}

test("role experiments: a change on trial runs as a version of the role, wins on findings, changes the role, and the watch undoes it", async () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [OPUS] } });
  const home = sim.c.home;
  const body = loadRole(home, "coder").body;
  const e = tryRole(sim.db, home, ME, {
    role: "coder",
    patch: { prompt: `${body}\n\n${RULE}` },
    hypothesis: "its PRs come back with findings the tests would have caught",
  });
  assert.equal(e.kind, "role");
  assert.equal(roleTrial(sim.db, "coder")?.id, e.id);
  assert.ok(!loadRole(home, "coder").body.includes(RULE), "the role itself is unchanged while it's on trial");

  // The challenger's runs start as the version: recorded on the run, and what the worker is given and its hooks load.
  chance.draw = () => 0;
  const first = await docs(sim, { minutes: 20, findings: 0 });
  assert.equal(variantOf(sim, first), e.id);
  assert.ok(compile(sim.c, { role: "coder", variant: e.id }).system.includes(RULE));
  assert.equal(hookEnv("coder", first, e.id).RADAR_ROLE_VARIANT, e.id);
  assert.equal(loadRole(home, "coder", e.id).name, "coder");
  for (let i = 1; i < MIN_JUDGED; i++) assert.equal(variantOf(sim, await docs(sim, { minutes: 20, findings: 0 })), e.id);
  // The rest run as written, and their reviews find more.
  chance.draw = () => 0.99;
  for (let i = 0; i < MIN_JUDGED; i++) assert.equal(variantOf(sim, await docs(sim, { minutes: 20, findings: 2 })), null);

  assert.deepEqual(settleExperiments(sim.db, nowMs(), "conductor", home).won, [e.id]);
  const imp = listImprovements(sim.db).find((i) => i.experiment === e.id);
  assert.equal(imp?.status, "applied");
  assert.equal(imp?.kind, "role");
  assert.match(imp?.report ?? "", /better: fewer review findings a ticket \(0\.0 vs 2\.0\)/);
  assert.match(imp?.report ?? "", /tried because its PRs come back/);
  assert.ok(loadRole(home, "coder").body.includes(RULE), "the win is written to the role");

  // The record stays on the role, with what got better and worse.
  assert.match(historyText(sim.db, "coder").join("\n"), /won: .*better: fewer review findings/);
  assert.match(historyLine(sim.db, "coder") ?? "", /Experiments: 1 \(1 won, 0 lost, 0 running\); in effect imp-/);

  // The person adds a skill after: the watch's undo puts back only the prompt.
  setRole(sim.db, home, ME, "coder", { skills: [...loadRole(home, "coder").skills, "research"] });
  for (let i = 0; i < MIN_JUDGED; i++) await docs(sim, { minutes: 20, fail: true });
  assert.deepEqual(settleExperiments(sim.db, nowMs(), "conductor", home).reverted, [imp?.id]);
  assert.ok(!loadRole(home, "coder").body.includes(RULE), "the change is undone");
  assert.equal(loadRole(home, "coder").body, body);
  assert.ok(loadRole(home, "coder").skills.includes("research"), "the person's later change stays");
  assert.match(listImprovements(sim.db).find((i) => i.id === imp?.id)?.why ?? "", /handed back 0\/6 .* against 6\/6/);
  assert.deepEqual(
    checkInvariants(sim.db, 0).filter((v) => v.invariant.startsWith("improve")),
    [],
  );
});

test("role experiments: who may try what, and what widens a role waits for the person below drive", () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [OPUS] } });
  const home = sim.c.home;
  const why = "it keeps guessing at what the API returns";
  assert.throws(
    () => tryRole(sim?.db as never, home, "agent:coder", { role: "researcher", patch: { budget: 9000 }, hypothesis: why }),
    /the person's, the lead's or the tuner's/,
  );
  assert.throws(
    () => tryRole(sim?.db as never, home, "agent:lead", { role: "researcher", patch: { budget: 9000 }, hypothesis: "" }),
    /--why/,
  );
  assert.throws(
    () =>
      tryRole(sim?.db as never, home, "agent:lead", {
        role: "researcher",
        patch: { budget: loadRole(home, "researcher").budget },
        hypothesis: why,
      }),
    /as it's written already/,
  );
  // Widening: refused to the tuner and the lead below drive, the person's own call, and Radar's at drive.
  const wider = { tools: [...loadRole(home, "researcher").tools, "write" as const] };
  assert.throws(() => tryRole(sim?.db as never, home, `agent:${TUNER}`, { role: "researcher", patch: wider, hypothesis: why }), /widens/);
  patchConfig(home, { autonomyMax: 4 });
  assert.equal(tryRole(sim.db, home, `agent:${TUNER}`, { role: "researcher", patch: wider, hypothesis: why }).kind, "role");
  patchConfig(home, { autonomyMax: 3 });
  // A second trial replaces the first; off and pinned roles aren't tried; the tuner isn't tuned.
  const next = tryRole(sim.db, home, "agent:lead", { role: "researcher", patch: { budget: 9000 }, hypothesis: why });
  assert.equal(roleTrial(sim.db, "researcher")?.id, next.id);
  assert.equal(roleTried(sim.db, "researcher").find((t) => t.experiment.id !== next.id)?.experiment.status, "stopped");
  setLevel(sim.db, ME, 0, "writer");
  assert.throws(() => tryRole(sim?.db as never, home, ME, { role: "writer", patch: { budget: 9000 }, hypothesis: why }), /off/);
  assert.throws(() => tryRole(sim?.db as never, home, ME, { role: TUNER, patch: { budget: 9000 }, hypothesis: why }), /isn't tuned/);
  // The tuner ships with the module, and loads like any role.
  assert.equal(roleInfo(home, TUNER).kind, "system");
});

test("role experiments: the tuner is filed for a role with enough work, once a fortnight, never beside a trial", async () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [OPUS] } });
  const home = sim.c.home;
  chance.draw = () => 0.99;
  const bad = await docs(sim, { minutes: 20, fail: true });
  for (let i = 1; i < TUNE_MIN_JUDGED - 1; i++) await docs(sim, { minutes: 20, findings: i === 1 ? 3 : 0 });
  assert.deepEqual(tuneRoles(sim.db, home), [], "not enough judged runs yet");
  await docs(sim, { minutes: 20 });
  const [filed] = tuneRoles(sim.db, home);
  assert.ok(filed);
  const t = getTicket(sim.db, filed);
  assert.equal(t?.role, TUNER);
  assert.match(t?.brief ?? "", /Tune|radar improve try coder/);
  assert.match(t?.brief ?? "", new RegExp(`- ${bad} .*1 failed run`));
  assert.match(t?.brief ?? "", /Nothing tried on coder yet/);
  assert.deepEqual(tuneRoles(sim.db, home), [], "its tuning is open");
  patchTicket(sim.db, ME, filed, { status: "cancelled" });
  assert.deepEqual(tuneRoles(sim.db, home), [], "tuned within the fortnight");
  sim.advance(15 * 86_400_000);
  for (let i = 0; i < TUNE_MIN_JUDGED; i++) await docs(sim, { minutes: 20 });
  tryRole(sim.db, home, ME, { role: "coder", patch: { budget: 9000 }, hypothesis: "its context gets cut" });
  assert.deepEqual(tuneRoles(sim.db, home), [], "a trial is running");
});

const arm = (back: number, failed: number, o: Partial<ArmStats> = {}): ArmStats => ({
  route: "x",
  runs: back + failed,
  back,
  failed,
  tokens: 1_000_000,
  costUsd: 2,
  minutes: 20,
  rounds: 1,
  findings: 2,
  stepBacks: 0,
  escalations: 0,
  ...o,
});

test("role experiments: the comparison says what got better and what got worse, and quality wins over spend", () => {
  const m = compare(arm(6, 0), arm(6, 0, { findings: 0.5, tokens: 1_500_000 }));
  assert.deepEqual(m.better, ["fewer review findings a ticket (0.5 vs 2.0)"]);
  assert.deepEqual(m.worse, ["1.5× more tokens"]);
  const won = verdict(arm(6, 0), arm(6, 0, { findings: 0.5, tokens: 1_500_000 }));
  assert.equal(won.status, "won", "better work is worth more tokens");
  assert.match(won.why, /better: fewer review findings .*; worse: 1\.5× more tokens/);
  assert.equal(verdict(arm(6, 0), arm(6, 0, { rounds: 2, tokens: 200_000 })).status, "running", "cheaper, but more PR rounds");
  assert.equal(verdict(arm(6, 0), arm(6, 0, { minutes: 10, tokens: 1_500_000 })).status, "running", "faster but dearer is no win");
});
