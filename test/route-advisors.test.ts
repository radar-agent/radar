// Route advisors (src/harness/routes.ts): a module suggesting which configuration a run tries first. What it suggests
// runs only within the person's switches and holds, never over a ticket's own model, and each advised run is recorded.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { parseRoute, ROUTE_ADVISORS } from "../src/harness/routes.ts";
import { loadModules } from "../src/lib/modules.ts";
import { patchTicket } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const OPUS = "claude/subscription/opus";
const SONNET = "claude/subscription/sonnet";
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
  loadModules(MODULES);
});

/** Loads a module that adds one advisor, beside the real ones. */
const withAdvisor = (advise: Parameters<typeof ROUTE_ADVISORS.add>[0]["advise"], id = "test") =>
  loadModules([...MODULES, { id: `advisor-${id}`, doc: "a test advisor", register: () => ROUTE_ADVISORS.add({ id, advise }) }]);
/** An advisor that tries Sonnet first on docs work. */
const challenger = () =>
  withAdvisor((q) => (q.ticket.labels.includes("docs") ? { routes: [parseRoute(SONNET), ...q.routes], note: "sonnet on docs" } : null));
/** A ticket with labels. */
const labelled = (s: Sim, title: string, labels: string[]) => {
  const t = s.ticket(title);
  patchTicket(s.db, "human:me", t.id, { labels });
  return s.get(t.id);
};
const routeOf = (s: Sim, id: string) =>
  (s.db.prepare("SELECT route FROM workers WHERE ticket = ? ORDER BY epoch DESC").get(id) as { route: string } | undefined)?.route;
const advised = (s: Sim, id: string) =>
  s.db.prepare("SELECT payload FROM events WHERE kind = 'route_advised' AND ticket = ?").all(id) as { payload: string }[];

test("an advisor's challenger runs, on the work it chose, and the run is recorded as advised", async () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [OPUS] } });
  challenger();
  const docs = labelled(sim, "Explain the retry setting", ["docs"]);
  const code = sim.ticket("Retry on 503");
  assert.deepEqual((await sim.tick()).sort(), [code.id, docs.id].sort());
  assert.equal(routeOf(sim, docs.id), SONNET);
  assert.equal(routeOf(sim, code.id), OPUS, "work it didn't choose runs as configured");
  assert.deepEqual(JSON.parse(advised(sim, docs.id)[0]?.payload ?? "{}"), { by: "test", note: "sonnet on docs", route: SONNET });
  assert.deepEqual(advised(sim, code.id), []);
});

test("what an advisor suggests runs only if the person switched it on, and never over a ticket's own model", async () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [OPUS] }, catalog: { models: { [SONNET]: { enabled: false } } } });
  challenger();
  const off = labelled(sim, "Explain the retry setting", ["docs"]);
  const own = labelled(sim, "Explain the backoff", ["docs"]);
  patchTicket(sim.db, "human:me", own.id, { model: OPUS });
  await sim.tick();
  assert.equal(routeOf(sim, off.id), OPUS, "a model switched off is passed over");
  assert.equal(routeOf(sim, own.id), OPUS);
  assert.deepEqual(advised(sim, own.id), [], "a ticket's own model isn't advised");
});

test("an advisor that throws is passed over", async () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [OPUS] } });
  withAdvisor(() => {
    throw new Error("no scorecard");
  }, "broken");
  const t = labelled(sim, "Explain the retry setting", ["docs"]);
  assert.deepEqual(await sim.tick(), [t.id]);
  assert.equal(routeOf(sim, t.id), OPUS);
});
