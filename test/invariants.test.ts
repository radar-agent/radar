// The invariants module (src/invariants/module.ts) through the extension points it fills: what it adds while loaded, and that
// taking it out leaves Radar working with none of it.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { resolve } from "../src/cli/command.ts";
import { commands } from "../src/cli/commands/index.ts";
import { MODULES } from "../src/cli/modules.ts";
import { CONDUCTOR_JOBS, runJobs } from "../src/conductor/jobs.ts";
import { event } from "../src/data/db.ts";
import { leadEvents, leadNewsKinds } from "../src/lead/wake.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { loadModules } from "../src/lib/modules.ts";
import { setClock } from "../src/lib/time.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { homeSummary } from "../src/ui/home.ts";
import { UI_ROUTES } from "../src/ui/routes.ts";
import { type World, world } from "./helpers.ts";

const T0 = Date.parse("2026-12-03T09:00:00Z");
let w: World;
beforeEach(() => {
  setClock(T0);
  w = world();
});
afterEach(() => {
  setClock(null);
  w.cleanup();
  loadModules(MODULES);
});
after(() => loadModules(MODULES));

const ctx = () => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: "human:me" });
const broke = () =>
  event(w.db, "conductor", "invariant_broken", null, { invariant: "only-lead-queues", what: "rd-x was queued by a worker" });
const ran = (words: string[]) => resolve(commands(), words)?.command.name;
const ackDenied = () => {
  const d = decide(
    { tool: "bash", name: "Bash", input: { command: "radar eval ack --all" }, cwd: w.dir },
    loadRole(w.home, "coder"),
    w.home,
  );
  return !d.allow;
};

test("invariants loaded: its commands, route, Home items, news for the lead, hourly check and permission rule are all there", () => {
  assert.equal(ran(["eval", "ack", "x"]), "eval ack");
  assert.equal(ran(["eval", "invariants"]), "eval invariants");
  assert.ok(UI_ROUTES.list().some((r) => r.path === "/api/invariants/ack"));
  assert.ok(CONDUCTOR_JOBS.list().some((j) => j.name === "invariants"));
  assert.ok(leadNewsKinds().includes("invariant_broken"));
  assert.ok(ackDenied(), "an agent may not acknowledge a break");

  broke();
  assert.deepEqual(
    homeSummary(ctx()).broken.map((b) => b.invariant),
    ["only-lead-queues"],
  );
  const news = leadEvents(w.db, 0).items.map((i) => i.text);
  assert.ok(news.some((t) => t.startsWith("Radar broke one of its own rules (only-lead-queues): rd-x was queued by a worker")));
});

test("invariants taken out: Radar runs without any of it, and its old events are no longer news or on Home", async () => {
  loadModules(MODULES.filter((m) => m.id !== "invariants"));
  assert.equal(ran(["eval", "ack", "x"]), "eval", "`radar eval` alone, which lists what there is");
  assert.equal(ran(["eval", "sycophancy"]), "eval sycophancy", "core's eval stays");
  assert.ok(!UI_ROUTES.list().some((r) => r.path === "/api/invariants/ack"));
  assert.ok(!leadNewsKinds().includes("invariant_broken"));
  assert.ok(!ackDenied(), "no rule for a command that isn't there");

  broke();
  assert.deepEqual(homeSummary(ctx()).broken, []);
  assert.deepEqual(leadEvents(w.db, 0).items, []);
  await runJobs({ ...ctx(), launcher: undefined } as never);
});

test("a conductor job that throws is logged and the loop goes on", async () => {
  const warned: string[] = [];
  loadModules([
    {
      id: "boom",
      doc: "fails",
      register: () =>
        CONDUCTOR_JOBS.add({
          name: "boom",
          run: () => {
            throw new Error("no");
          },
        }),
    },
    { id: "after", doc: "runs", register: () => CONDUCTOR_JOBS.add({ name: "after", run: () => void warned.push("after ran") }) },
  ]);
  await runJobs({ log: { warn: (e: string, m: string) => warned.push(`${e}: ${m}`) } } as never);
  assert.deepEqual(warned, ["boom_failed: no", "after ran"]);
});
