import assert from "node:assert/strict";
import { after, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { loadModules, type Module, moduleStatus, point } from "../src/lib/modules.ts";

const things = point<string>("test-things");
const mod = (id: string, items: string[], o: Partial<Module> = {}): Module => ({
  id,
  doc: `the ${id} module`,
  register: () => things.add(...items),
  ...o,
});
// Leave the modules as a process has them for whatever test file runs next in this process.
after(() => loadModules(MODULES));

test("modules: each adds to extension points once loaded, after what it needs, and its contributions say whose they are", () => {
  const r = loadModules([mod("b", ["from b"], { needs: ["a"] }), mod("a", ["from a", "also a"])]);
  assert.deepEqual(r, { loaded: ["a", "b"], skipped: [] });
  assert.deepEqual(things.list(), ["from a", "also a", "from b"], "a first: b needs it");
  assert.deepEqual(
    things.owned().map((o) => o.module),
    ["a", "a", "b"],
  );
  loadModules([mod("a", ["again"])]);
  assert.deepEqual(things.list(), ["again"], "loading again starts clean");
});

test("modules: taking one out leaves the rest working; what needed it is skipped, and says why", () => {
  const r = loadModules([
    mod("prs", ["prs"], { needs: ["forge"] }),
    mod("evals", ["evals"]),
    mod("drafts", ["drafts"], { needs: ["prs"] }),
  ]);
  assert.deepEqual(r.loaded, ["evals"]);
  assert.deepEqual(r.skipped, [
    { id: "prs", why: "needs forge, which isn't installed" },
    { id: "drafts", why: "needs prs, which isn't loaded" },
  ]);
  assert.deepEqual(things.list(), ["evals"]);
  assert.deepEqual(moduleStatus(), r, "radar doctor reads the last load");
});

test("modules: needs in a cycle, or a register that throws, load nothing of theirs", () => {
  const r = loadModules([
    mod("x", ["x"], { needs: ["y"] }),
    mod("y", ["y"], { needs: ["x"] }),
    {
      id: "broken",
      doc: "adds one thing, then fails",
      register: () => {
        things.add("half");
        throw new Error("no config section");
      },
    },
    mod("fine", ["fine"]),
  ]);
  assert.deepEqual(r.loaded, ["fine"]);
  assert.deepEqual(
    r.skipped.map((s) => `${s.id}: ${s.why}`),
    ["y: needs x, which needs it back", "x: needs y, which isn't loaded", "broken: failed to load: no config section"],
  );
  assert.deepEqual(things.list(), ["fine"], "nothing half-registered stays");
});

test("modules: two with one id, an extension point declared twice, or an add outside register, are mistakes", () => {
  assert.throws(() => loadModules([mod("a", []), mod("a", [])]), /two modules are called a/);
  assert.throws(() => point("test-things"), /declared twice/);
  assert.throws(() => things.add("stray"), /from a module's register/);
});
