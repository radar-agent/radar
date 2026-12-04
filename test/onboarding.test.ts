import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, writeDefaultConfig } from "../src/lib/config.ts";
import { ensureHome, homeAt } from "../src/lib/home.ts";
import { chooseHarness } from "../src/onboarding/onboarding.ts";
import "./helpers.ts"; // a test home: no Time Machine exclusion, no keychain, no GPU probe

test("radar init --harness: the choice is saved, so auto's preference for pi never decides for someone with two", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-test-"));
  try {
    const home = ensureHome(homeAt(dir));
    const cfgPath = writeDefaultConfig(home);
    assert.equal(loadConfig(home).harness, "auto");

    chooseHarness(home, "claude");
    assert.equal(loadConfig(home).harness, "claude");
    assert.equal(JSON.parse(readFileSync(cfgPath, "utf8")).harness, "claude");

    chooseHarness(home, "auto");
    assert.equal(loadConfig(home).harness, "auto");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("radar init --harness: a name Radar doesn't know is refused with the names it does, and nothing is written", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-test-"));
  try {
    const home = ensureHome(homeAt(dir));
    writeDefaultConfig(home);
    assert.throws(() => chooseHarness(home, "claude-code"), /--harness is auto or one of claude, pi, codex, grok \(got claude-code\)/);
    assert.equal(loadConfig(home).harness, "auto");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
