// The starter workflows (src/flows/starters.ts): each one a person may save as it is, so each checks with no problem
// at all, names nothing of anyone's (no repo, role or person), and a dry run of it reaches an end.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { dryRun } from "../src/flows/dry-run.ts";
import { STARTERS, starter } from "../src/flows/starters.ts";
import { checkDoc, liveVersion, saveWorkflow } from "../src/flows/store.ts";
import { loadModules } from "../src/lib/modules.ts";
import { FORMAT } from "../src/lib/workflow-doc.ts";
import { Sim } from "./sim.ts";

const ME = "human:sam";
loadModules(MODULES);
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
});
const fresh = () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  return sim;
};

/** Every value in a document, with where it is. */
const leaves = (v: unknown, at = ""): [string, unknown][] =>
  v && typeof v === "object"
    ? Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => leaves(x, at ? `${at}.${k}` : k))
    : [[at, v]];

test("every starter checks with no problems, and names no repo, role or person of anyone's", () => {
  const s = fresh();
  assert.ok(STARTERS.length >= 4);
  for (const st of STARTERS) {
    assert.deepEqual(checkDoc(s.db, s.w.home, st.id, st.doc), [], `${st.id} checks clean: every outcome leads somewhere`);
    assert.ok(st.about && st.shows.length, `${st.id} says what it does and what it shows`);
    for (const [at, v] of leaves(st.doc)) {
      assert.ok(!/\.role$/.test(at), `${st.id} leaves the role to the stage's rules (${at})`);
      if (/\.repo$/.test(at)) assert.ok(v === null || /^\{.+\}$/.test(String(v)), `${st.id}'s repo comes from the run (${at}: ${v})`);
    }
  }
});

test("every starter dry-runs to an end, its main path and its other ones", () => {
  const s = fresh();
  const c = { db: s.db, home: s.w.home };
  const input: Record<string, Record<string, string>> = {
    "second-opinion": { question: "Move the docs site to its own repo?" },
    release: { version: "1.4.0" },
  };
  for (const st of STARTERS) saveWorkflow(s.db, s.w.home, ME, st.id, st.doc, { why: "a starter" });
  const run = (id: string, assume: Record<string, string> = {}) => {
    const r = dryRun(c, ME, id, { ...(input[id] ? { input: input[id] } : {}), assume });
    assert.equal(r.stuck, null, `${id} ${JSON.stringify(assume)}: ${r.stuck}`);
    return r.end;
  };
  assert.equal(run("triage"), "fixed", "a trigger's event has every field its type declares, so the brief reads the report's task");
  assert.equal(run("triage", { triage: "question" }), "answered");
  assert.equal(run("triage", { triage: "noise" }), "closed");
  assert.equal(run("customer-request"), "shipped", "a bug: its root cause, a case, its parts built under it, a reply queued");
  assert.equal(run("customer-request", { triage: "feature" }), "shipped", "a feature request: its options researched, then the same");
  assert.equal(run("customer-request", { triage: "other" }), "answered");
  assert.equal(run("customer-request", { triage: "noise" }), "closed");
  assert.equal(run("weekly-review"), "filed", "a guessed list has an item, so the map files one task");
  assert.equal(run("weekly-review", { approve: "skip" }), "skipped");
  assert.equal(run("second-opinion"), "yes");
  assert.equal(run("second-opinion", { con: "cancelled", decide: "no" }), "no", "a side that didn't finish still gets weighed");
  assert.equal(run("release"), "released");
  assert.equal(run("release", { check: "blocked" }), "held");
});

test("a starter saved by name is a workflow like any other: its own versions from there", () => {
  const s = fresh();
  const st = starter("weekly-review");
  assert.ok(st);
  saveWorkflow(s.db, s.w.home, ME, "my-review", JSON.stringify(st.doc), { why: "from the weekly-review starter" });
  assert.equal(liveVersion(s.db, "my-review")?.version, 1);
  assert.equal(starter("nope"), null);
});

test("a read inside coalesce(…) may be missing without a warning; the same read outside one still warns", () => {
  const s = fresh();
  const doc = (expr: string) => ({
    radar: FORMAT,
    title: "x",
    nodes: {
      start: { type: "core/start@1" },
      a: { type: "core/agent@1", after: ["start.fired"], params: { title: "a", repo: null } },
      b: { type: "core/agent@1", after: ["a.done"], params: { title: "b", repo: null }, outputs: { n: { type: "number" } } },
      sum: { type: "core/compute@1", after: ["b.done", "a.cancelled"], params: { values: { n: { expr, type: "number" } } } },
    },
    ends: { done: ["sum.done"], dropped: ["sum.failed", "b.cancelled", "b.no-output"] },
  });
  const warns = (expr: string) => checkDoc(s.db, s.w.home, "x", doc(expr)).filter((p) => p.code === "maybe-missing").length;
  assert.equal(warns("coalesce(b.n, 0) + 1"), 0);
  assert.equal(warns("b.n + 1"), 1);
  assert.equal(warns("coalesce(b.n, 0) + b.n"), 1, "a bare read beside a guarded one");
});
