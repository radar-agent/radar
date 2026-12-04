// Whether a model's provider may train on what Radar sends it: every connection answers, the person can check one,
// and "never use models that may train on my code" keeps the rest from running.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { applyCatalog, layerOff, trainsFor } from "../src/harness/catalog.ts";
import { setOpenRouterNoTraining } from "../src/harness/data-use.ts";
import { piOpenRouterPrivate, setPiOpenRouterPrivate } from "../src/harness/offers.ts";
import { dataUse } from "../src/harness/registry.ts";
import { parseRoute } from "../src/harness/routes.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { world } from "./helpers.ts";

let piDir: string;
const saved = process.env.PI_CODING_AGENT_DIR;
before(() => {
  piDir = mkdtempSync(join(tmpdir(), "radar-pi-data-")); // never the person's own pi settings
  process.env.PI_CODING_AGENT_DIR = piDir;
  setOpenRouterNoTraining(["deepseek/deepseek-v3.2", "z-ai/glm-5.3"]);
});
after(() => {
  if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = saved;
  rmSync(piDir, { recursive: true, force: true });
});

const trains = (route: string, custom = false) => dataUse(parseRoute(route), custom).trains;

test("every connection answers: API terms don't train, plans depend on your setting, your servers keep it", () => {
  assert.equal(trains("claude/api/opus"), "no");
  assert.equal(trains("claude/subscription/opus"), "setting", "Free, Pro and Max train only if you allow it");
  assert.equal(trains("codex/api/gpt-6.2-sol"), "no");
  assert.equal(trains("codex/subscription/gpt-6.2-sol"), "setting");
  assert.equal(trains("pi/ollama/qwen3-coder:30b", true), "no", "a server you run");
  assert.equal(trains("pi/anthropic/claude-opus-5-5"), "no", "pi on an Anthropic key");
  assert.equal(trains("pi/google/gemini-3-pro"), "setting", "free tier trains, paid doesn't");
  assert.equal(trains("pi/deepseek/deepseek-chat"), "unknown");
  assert.match(dataUse(parseRoute("claude/subscription/opus")).check ?? "", /claude\.ai\/settings/, "it says where to check");
});

test("OpenRouter: a model no provider serves without training may train; otherwise Radar's routing or your account decides", () => {
  assert.equal(trains("pi/openrouter/some/model-that-trains"), "may");
  assert.equal(trains("pi/openrouter/deepseek/deepseek-v3.2"), "setting", "until pi asks OpenRouter for providers that don't train");
  assert.equal(trains("codex/openrouter/deepseek/deepseek-v3.2"), "setting", "Codex can't ask per request: your account decides");
  setPiOpenRouterPrivate(true);
  try {
    assert.equal(trains("pi/openrouter/deepseek/deepseek-v3.2"), "no");
    assert.equal(trains("pi/openrouter/some/model-that-trains"), "may", "no routing makes a model with no such provider safe");
  } finally {
    setPiOpenRouterPrivate(false);
  }
});

test("pi's routing setting is written into its models.json without touching anything else, and taken out cleanly", () => {
  const file = join(piDir, "models.json");
  writeFileSync(
    file,
    JSON.stringify({
      providers: {
        ollama: { baseUrl: "http://127.0.0.1:11434/v1", models: [] },
        openrouter: { compat: { openRouterRouting: { order: ["x"] } } },
      },
    }),
  );
  setPiOpenRouterPrivate(true);
  assert.equal(piOpenRouterPrivate(), true);
  const on = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(on.providers.openrouter.compat.openRouterRouting, { order: ["x"], data_collection: "deny" });
  assert.ok(on.providers.ollama.baseUrl, "your server stays");
  setPiOpenRouterPrivate(false);
  assert.deepEqual(
    JSON.parse(readFileSync(file, "utf8")).providers.openrouter,
    { compat: { openRouterRouting: { order: ["x"] } } },
    "only Radar's key goes",
  );
});

test("with the switch on, only configurations not trained on run; a connection you've checked counts", () => {
  const cfg = (catalog: object) => ({ ...DEFAULT_CONFIG, catalog });
  const on = applyCatalog({}, [{ op: "privacy", noTraining: true }]);
  assert.deepEqual(on.privacy, { noTraining: true });
  const sub = parseRoute("claude/subscription/opus");
  assert.match(String(layerOff(cfg(on), sub)), /may be trained on what it's sent/);
  assert.equal(layerOff(cfg(on), parseRoute("claude/api/opus")), null);
  assert.equal(layerOff(cfg({}), sub), null, "off: everything switched on runs");
  const checked = applyCatalog(on, [{ op: "checked", connection: "claude/subscription", on: true }]);
  assert.equal(layerOff(cfg(checked), sub), null, "you turned training off in claude.ai");
  assert.equal(trainsFor(cfg(checked), sub, dataUse(sub)).trains, "no");
  const may = parseRoute("pi/openrouter/some/model-that-trains");
  const pickedOn = applyCatalog(checked, [
    { op: "checked", connection: "pi/openrouter", on: true },
    { op: "switch", target: "pi/openrouter/some/model-that-trains", on: true },
  ]);
  assert.match(String(layerOff(cfg(pickedOn), may)), /may be trained/, "a check can't vouch for a model none of whose providers promise");
  assert.equal(applyCatalog(on, [{ op: "privacy", noTraining: false }]).privacy, undefined);
  assert.deepEqual(
    applyCatalog({}, [{ op: "switch", target: "codex", on: false }]).harnesses,
    { codex: { enabled: false } },
    "any registered harness can be switched off",
  );
});

test("where your code may go is the person's call: the lead can't change the switch or the checks", () => {
  const w = world();
  try {
    const lead = loadRole(w.home, "lead");
    for (const cmd of ["radar models privacy on", "radar models privacy off", "radar models checked claude/subscription"])
      assert.equal(decide({ tool: "bash", name: "Bash", input: { command: cmd }, cwd: "/tmp" }, lead, w.home).allow, false, cmd);
    assert.equal(
      decide({ tool: "bash", name: "Bash", input: { command: "radar models privacy" }, cwd: "/tmp" }, lead, w.home).allow,
      true,
      "reading where each stands is fine",
    );
  } finally {
    w.cleanup();
  }
});
