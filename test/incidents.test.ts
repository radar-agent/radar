// Incident replays: each file in test/incidents/ re-runs a failure through the real code, asserts what should
// happen, and then checks every invariant (src/invariants/invariants.ts).
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { type Incident, Sim } from "./sim.ts";

const dir = new URL("./incidents/", import.meta.url);
for (const f of readdirSync(dir)
  .filter((x) => x.endsWith(".ts"))
  .sort()) {
  const inc = (await import(new URL(f, dir).href)).default as Incident;
  test(`incident ${inc.id}: ${inc.incident.slice(0, 90)}…`, async () => {
    const sim = new Sim(inc.start);
    try {
      await inc.run(sim);
      const broken = sim.violations();
      assert.deepEqual(
        broken.map((v) => `${v.invariant}: ${v.what}`),
        [],
        "every invariant holds",
      );
    } finally {
      sim.close();
    }
  });
}
