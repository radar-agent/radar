// What every service must be (src/services/README.md): a folder of its own whose definition says what it is, how to
// connect it, what the lead is told and what it offers; its commands spelled `radar <id> <verb>`; who may run them
// decided by Radar, not the service; and the lead told about it only while it's connected.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { resolve } from "../src/cli/command.ts";
import { commands } from "../src/cli/commands/index.ts";
import { situation } from "../src/context/situation.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { actionRefused, runAction } from "../src/services/actions.ts";
import { servicesBrief } from "../src/services/brief.ts";
import { BUILT_IN } from "../src/services/index.ts";
import { type Service, ServiceError } from "../src/services/service.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const helpOf = (h: string | string[]) => (typeof h === "string" ? [h] : h);

for (const s of BUILT_IN)
  test(`service ${s.id} keeps the contract`, () => {
    assert.ok(existsSync(`src/services/${s.id}/index.ts`), `${s.id} lives in src/services/${s.id}/`);
    assert.match(s.id, /^[a-z][a-z0-9-]*$/);
    assert.ok(s.name && s.doc && s.connect, "it says what it is and how to connect it");
    assert.ok(s.brief, "it tells the lead what it gives, for when it's connected");
    assert.ok(s.secrets.length || s.connected, "it can tell whether it's connected");
    const verbs = (s.actions ?? []).map((a) => a.verb);
    assert.equal(new Set(verbs).size, verbs.length, "each verb once");
    for (const a of s.actions ?? []) {
      assert.match(helpOf(a.help)[0] ?? "", new RegExp(`^radar ${s.id} ${a.verb}\\b`), `${a.verb}'s help starts with its command`);
      assert.equal(resolve(commands(), [s.id, a.verb])?.command.name, `${s.id} ${a.verb}`, `radar ${s.id} ${a.verb} runs it`);
      assert.ok(!a.run !== !a.send, `${a.verb} either runs or sends, not both`);
      if (a.send) assert.equal(a.access, "write", `${a.verb} sends, so it writes`);
      assert.equal(actionRefused(s, a, "lead"), null, "the lead may run it");
      assert.equal(actionRefused(s, a, null), null, "the person may run it");
      if (!(a.access === "read" && s.readers?.includes("coder")))
        assert.ok(actionRefused(s, a, "coder"), "a worker may not, unless named a reader");
    }
    if (s.mcp) assert.ok(s.mcp.reads, "an MCP server says which of its tools only read");
  });

/** A service made for the test: connected when its secret is in the vault. */
const fake = (o: Partial<Service> = {}): Service => ({
  id: "acme",
  name: "Acme",
  doc: "Acme's tickets.",
  brief: "Acme's support tickets, for customer context.",
  secrets: ["ACME_TOKEN"],
  connect: "radar secret set ACME_TOKEN",
  check: async () => ({ ok: true, account: "me@acme" }),
  sources: [],
  readers: ["researcher"],
  actions: [
    { verb: "find", access: "read", help: "radar acme find <words>   search tickets", run: async (_c, a) => `found ${a.pos.join(" ")}` },
    { verb: "close", access: "write", help: "radar acme close <id>   close one", run: async (_c, a) => `closed ${a.pos[0]}` },
  ],
  ...o,
});

test("who may run a service's action: the person and the lead any, a named reader its reads, nobody else; changes are recorded", async () => {
  const s = fake();
  const c = (role: string | null) => ({
    db: w.db,
    home: w.home,
    cfg: DEFAULT_CONFIG,
    log: consoleLogger("t", "off"),
    actor: "human:me",
    role,
  });
  const args = (...pos: string[]) => ({ pos, flags: new Map<string, string[]>() });
  await assert.rejects(runAction(c("lead"), s, "find", args("x")), /Acme isn't connected: radar secret set ACME_TOKEN/);
  setSecret(w, "human:me", "ACME_TOKEN", "acme-test-token-0000");
  assert.equal(await runAction(c("lead"), s, "find", args("refunds")), "found refunds");
  assert.equal(await runAction(c("researcher"), s, "find", args("refunds")), "found refunds");
  await assert.rejects(runAction(c("researcher"), s, "close", args("7")), /your lead's \(today, Radar\)/);
  await assert.rejects(runAction(c("coder"), s, "find", args("x")), ServiceError);
  assert.equal(await runAction(c(null), s, "close", args("7")), "closed 7");
  await assert.rejects(runAction(c(null), s, "nope", args()), /no action nope \(it has: find, close\)/);
  const calls = w.db.prepare("SELECT payload FROM events WHERE kind = 'service_call'").all() as { payload: string }[];
  assert.deepEqual(
    calls.map((r) => JSON.parse(r.payload)),
    [{ service: "acme", action: "close", result: "closed 7" }],
    "the change is recorded, the reads aren't",
  );
});

test("the lead is told about a service only while it's connected: what it gives and the commands it may run", () => {
  const s = fake();
  assert.deepEqual(servicesBrief(w.db, [s]), [], "not connected: not a word");
  assert.doesNotMatch(situation({ db: w.db, home: w.home, cfg: w.cfg }), /Connected services/);
  setSecret(w, "human:me", "ACME_TOKEN", "acme-test-token-0000");
  const brief = servicesBrief(w.db, [s]).join("\n");
  assert.match(brief, /## Connected services/);
  assert.match(brief, /\*\*Acme\*\*: Acme's support tickets, for customer context\./);
  assert.match(brief, /`radar acme find <words>` search tickets/);
  assert.match(brief, /`radar acme close <id>` close one/);
  assert.doesNotMatch(servicesBrief(w.db, [s], "coder").join("\n"), /acme close/, "a role is told only what it may run");
  assert.match(servicesBrief(w.db, [s], "researcher").join("\n"), /acme find/);
});
