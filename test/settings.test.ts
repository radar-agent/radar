// The settings catalog (src/settings/catalog.ts): every setting a person can change is explained there, so none ships
// as a bare key in the UI or a mystery to the lead.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CONFIG, shepherdTriggers } from "../src/lib/config.ts";
import { decide } from "../src/policy/policy.ts";
import { resource } from "../src/resources/registry.ts";
import { loadRole } from "../src/roles/roles.ts";
import { CONFIG_KEYS, findSettings, GROUPS, SETTINGS } from "../src/settings/catalog.ts";
import { world } from "./helpers.ts";

test("every config key and every repo field a person can set has a catalog entry; every entry is a real one", () => {
  const top = new Set(SETTINGS.filter((s) => s.scope === "config").map((s) => s.key.split(".")[0]));
  assert.deepEqual(
    CONFIG_KEYS.filter((k) => !top.has(k)),
    [],
    "config keys with no entry",
  );
  const budget = Object.keys(DEFAULT_CONFIG.budget);
  for (const k of budget)
    assert.ok(
      SETTINGS.some((s) => s.key === `budget.${k}`),
      `budget.${k} has no entry`,
    );
  const repoFields = Object.entries(resource("repo").fields)
    .filter(([, f]) => f.access === "rw")
    .map(([k]) => k);
  const repo = new Set(SETTINGS.filter((s) => s.scope === "repo").map((s) => s.key));
  assert.deepEqual(
    repoFields.filter((k) => !repo.has(k)),
    [],
    "repo fields with no entry",
  );
  for (const s of SETTINGS) {
    if (s.scope === "config") assert.ok(CONFIG_KEYS.includes(s.key.split(".")[0] as string), `${s.key} isn't a config key`);
    else assert.ok(repoFields.includes(s.key), `${s.key} isn't a repo field`);
    assert.ok(
      GROUPS.some((g) => g.id === s.group && g.scope === s.scope),
      `${s.key}: no group ${s.group}`,
    );
    assert.ok(s.label && s.summary.endsWith("."), `${s.key}: a label and a one-line summary`);
    if (s.kind === "choice") assert.ok(s.choices?.length, `${s.key}: a choice lists its choices`);
    if (s.kind === "managed") assert.ok(s.managedAt, `${s.key}: says where it's set`);
  }
  const enums = Object.entries(resource("config").fields).filter(([, f]) => f.type === "enum");
  for (const [k, f] of enums) {
    const s = SETTINGS.find((x) => x.key === k);
    if (s?.kind === "choice")
      assert.deepEqual(s.choices?.map((c) => c.value).sort(), [...(f.values ?? [])].sort(), `${k}: every value explained`);
  }
});

test("a person's words find the setting that does it", () => {
  assert.equal(findSettings("open prs as drafts")[0]?.key, "prOpen");
  assert.equal(findSettings("rebase without asking")[0]?.key, "trunk_push");
  assert.equal(findSettings("docker disk full")[0]?.key, "budget.dockerMaxGB");
  assert.equal(findSettings("more agents", "config")[0]?.key, "maxWorkers");
});

test("the lead may change settings (the person's word, in their session); a worker may not", () => {
  const w = world();
  try {
    const call = (command: string) => ({ tool: "bash" as const, name: "Bash", input: { command }, cwd: w.home.root });
    for (const cmd of [
      "radar patch config config --gate off",
      "radar repo set my-app --trunk-push rewrite-with-lease",
      "radar stream set catalog --reserve 2",
    ]) {
      assert.equal(decide(call(cmd), loadRole(w.home, "lead"), w.home).allow, true, `lead: ${cmd}`);
      assert.equal(decide(call(cmd), loadRole(w.home, "coder"), w.home).allow, false, `coder: ${cmd}`);
    }
    for (const cmd of ["radar repo remove my-app", "radar trash empty", "radar mcp add x https://x", "radar delete config config"])
      assert.equal(decide(call(cmd), loadRole(w.home, "lead"), w.home).allow, false, `even the lead: ${cmd}`);
    // The catalog and the policy agree: what the catalog marks the person's, the lead is refused; the rest it may set.
    const lead = loadRole(w.home, "lead");
    for (const s of SETTINGS.filter((x) => x.kind !== "managed")) {
      const [k] = s.key.split(".");
      const cmd = s.scope === "repo" ? `radar patch repo my-app --${k} x` : `radar patch config config --${k} x`;
      assert.equal(decide(call(cmd), lead, w.home).allow, !s.personOnly, `${s.key}: ${s.personOnly ? "the person's" : "the lead may"}`);
    }
    for (const s of SETTINGS.filter((x) => x.kind === "managed" && x.personOnly && x.managedAt?.cli))
      assert.equal(decide(call(s.managedAt?.cli as string), lead, w.home).allow, false, `${s.key}: ${s.managedAt?.cli}`);
  } finally {
    w.cleanup();
  }
});

test("prShepherdOn is one or more of reviews, checks, conflicts, kept in that order", () => {
  assert.deepEqual(shepherdTriggers(["conflicts", "reviews"], "x"), ["reviews", "conflicts"]);
  assert.deepEqual(shepherdTriggers("checks, reviews", "x"), ["reviews", "checks"]);
  for (const bad of [[], ["ci"], "nope", 3])
    assert.throws(() => shepherdTriggers(bad, "prShepherdOn"), /one or more of reviews, checks, conflicts/);
});
