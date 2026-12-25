// What a workflow's own code (a script node, a plugin's command node) may send: it runs with nobody at the keyboard, so
// it's never the person to Radar's commands, whoever saved the workflow or started the run. What it sends to people
// waits for the person's OK like any agent's; and what it prints reaches the next step whole, or the step fails.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import * as execs from "../src/flows/data/wf-execs.ts";
import * as runs from "../src/flows/data/wf-runs.ts";
import { advanceAll, startRun } from "../src/flows/run.ts";
import { saveWorkflow } from "../src/flows/store.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { MAX_OUTPUT } from "../src/lib/detached.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { loadModules } from "../src/lib/modules.ts";
import { envUnattended } from "../src/lib/self.ts";
import { type Doc, FORMAT, type Node } from "../src/lib/workflow-doc.ts";
import { readNodeSources } from "../src/nodes/types.ts";
import { pluginsDir } from "../src/plugins/plugins.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { runAction } from "../src/services/actions.ts";
import { waitingOutbox } from "../src/services/outbox.ts";
import type { Service } from "../src/services/service.ts";
import { type World, world } from "./helpers.ts";

loadModules(MODULES);
const ME = "human:sam";
let w: World;
beforeEach(() => {
  w = world();
  mkdirSync(w.home.roles, { recursive: true });
  writeFileSync(
    join(w.home.roles, "sender.md"),
    "---\ndescription: a script, for the tests\nscript: true\ntools: [bash, read]\n---\necho\n",
  );
  const root = join(pluginsDir(w.home), "mailer");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  mkdirSync(join(root, "bin"), { recursive: true });
  const node = {
    name: "send",
    title: "Send",
    summary: "Sends a reply",
    use: "When a reply is ready",
    run: "send",
    outputs: [{ name: "role", type: "text", about: "who it ran as" }],
    outcomes: [{ name: "sent", about: "it ran" }],
  };
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "mailer", metadata: { radar: { nodes: [node] } } }));
  writeFileSync(join(root, "bin", "send"), `#!/bin/sh\n${SAYS_ROLE}\n`, { mode: 0o755 });
  readNodeSources(w.home, { fresh: true });
});
afterEach(() => w.cleanup());

const SAYS_ROLE = `echo '{"outcome":"sent","outputs":{"role":"'"$RADAR_ROLE"'"}}'`;
const script = (commands: string[]): Node => ({
  type: "core/script@1",
  params: { role: "sender", commands },
  outcomes: ["sent"],
  outputs: { role: { type: "text", about: "who it ran as" }, text: { type: "text", about: "what it printed" } },
  after: ["start.fired"],
});

/** Runs a one-step workflow for `actor` to its end; returns the step as it ended. */
async function step(node: Node, actor: string) {
  const c = { db: w.db, home: w.home };
  const d: Doc = {
    radar: FORMAT,
    title: "One step",
    nodes: { start: { type: "core/start@1" }, send: node },
    ends: { sent: ["send.sent"], failed: ["send.failed", "send.timed-out", ...(node.type.startsWith("core/") ? ["send.done"] : [])] },
  };
  saveWorkflow(w.db, w.home, ME, "one-step", d, { why: "for the test" });
  const r = startRun(c, actor, "one-step", { title: "x", system: actor === "radar" });
  for (let i = 0; i < 200 && runs.get(w.db, r.id)?.status === "running"; i++) {
    await new Promise((ok) => setTimeout(ok, 50));
    advanceAll(c);
  }
  const e = execs.ofRun(w.db, r.id).find((x) => x.node === "send");
  assert.ok(e);
  return { ended: runs.get(w.db, r.id)?.ended_by, outputs: e.outputs, error: e.error };
}

const acme: Service = {
  id: "acme",
  name: "Acme",
  doc: "Acme.",
  brief: "Acme's inbox.",
  secrets: ["ACME_TOKEN"],
  connect: "radar secret set ACME_TOKEN",
  check: async () => ({ ok: true }),
  sources: [],
  actions: [
    {
      verb: "reply",
      access: "write",
      help: "radar acme reply <id> <text>",
      send: {
        audience: "as-person",
        compose: async (_c, a) => ({ target: `customer ${a.pos[0]}`, text: a.pos.slice(1).join(" "), payload: {} }),
        deliver: async () => assert.fail("it went out without the person's OK"),
      },
    },
  ],
};

test("a script's or a plugin step's reply to a customer waits for the person, whoever the run is for", async () => {
  setSecret(w, ME, "ACME_TOKEN", "acme-test-token-0000");
  let held = 0;
  for (const actor of [ME, "human:sam via ui", "agent:lead", "radar"])
    for (const node of [script([SAYS_ROLE]), { type: "mailer/send@1", after: ["start.fired"] } satisfies Node]) {
      const at = `${node.type} for ${actor}`;
      const r = await step(node, actor);
      assert.equal(r.ended, "sent", `${at}: ${r.error ?? ""}`);
      const role = String(r.outputs.role);
      assert.equal(role, "lead", at);
      // The action `radar acme reply` runs, as the command line opens it in that environment.
      const c = { db: w.db, home: w.home, cfg: DEFAULT_CONFIG, log: consoleLogger("t", "off"), actor: `agent:${role}`, role };
      assert.match(await runAction(c, acme, "reply", { pos: ["7", "Fixed now"], flags: new Map() }), /^Held for the person's OK/, at);
      assert.equal(waitingOutbox(w.db).length, ++held, at);
    }
});

test("a run's script is never the person: an agent's as that agent, anyone else's as the lead", () => {
  for (const actor of [ME, "human:sam via ui", "human:sam via lead", "agent:lead", "radar"])
    assert.equal(envUnattended(actor, { RADAR_TICKET: "rd-1", RADAR_EPOCH: "2" }).RADAR_ROLE, "lead", actor);
  assert.equal(envUnattended("radar", { RADAR_TICKET: "rd-1" }).RADAR_TICKET, undefined, "a run's own markers never pass on");
  assert.equal(envUnattended("agent:triager", {}).RADAR_ROLE, "triager");
  assert.throws(() => envUnattended("agent:worker-rd-1", {}), /can't run Radar's commands/);
});

test("a step's output reaches the next step whole; more than a step may hand on fails it, saying so", async () => {
  const long = "x".repeat(20_000);
  writeFileSync(join(w.home.root, "long.json"), JSON.stringify({ outcome: "sent", outputs: { text: long } }));
  const whole = await step(script([`cat ${join(w.home.root, "long.json")}`]), ME);
  assert.equal(whole.ended, "sent", whole.error ?? "");
  assert.equal(whole.outputs.text, long);

  writeFileSync(join(w.home.root, "huge.txt"), `${"y".repeat(MAX_OUTPUT)}\n`);
  const huge = await step(script([`cat ${join(w.home.root, "huge.txt")}`, SAYS_ROLE]), ME);
  assert.equal(huge.ended, "failed");
  assert.match(huge.error ?? "", /it printed 3 MB, more than the 2 MB a step may hand on/);
});
