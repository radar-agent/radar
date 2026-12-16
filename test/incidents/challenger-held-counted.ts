import assert from "node:assert/strict";
import * as requests from "../../src/data/tables/requests.ts";
import { explorationUse } from "../../src/evals/arms.ts";
import { chance, MIN_JUDGED, runningExperiments, standings } from "../../src/evals/experiments.ts";
import { nowMs } from "../../src/lib/time.ts";
import { createTicket, patchTicket } from "../../src/tasks/tickets.ts";
import type { Incident, Sim } from "../sim.ts";

const OPUS = "claude/subscription/opus";
const PI = "pi/openrouter/deepseek/deepseek-v4.1-flash";
const LIMIT = "OpenRouter: You've hit your limit · resets 11pm (America/Los_Angeles)";

const routeOf = (sim: Sim, id: string) =>
  (sim.db.prepare("SELECT route FROM workers WHERE ticket = ? ORDER BY epoch DESC LIMIT 1").get(id) as { route: string }).route;
/** The experiment tags the conductor put on a ticket's starts, with the configuration each start really got. */
const starts = (sim: Sim, id: string) =>
  (sim.db.prepare("SELECT payload FROM events WHERE kind = 'route_advised' AND ticket = ? ORDER BY seq").all(id) as { payload: string }[])
    .map((r) => JSON.parse(r.payload) as { route: string; tag?: { arm: string } })
    .map((p) => ({ route: p.route, arm: p.tag?.arm ?? null }));

/** A ticket the conductor starts (docs in the repo, or research outside it); it spends `tokens` and hands back, or
 *  ends with `why`. */
async function docs(sim: Sim, o: { tokens?: number; why?: string; research?: boolean } = {}): Promise<string> {
  const t = o.research
    ? createTicket(sim.db, "human:sam", { title: `Compare queue libraries ${nowMs()}`, repo: null })
    : sim.ticket(`docs: page ${nowMs()}`);
  if (!o.research) patchTicket(sim.db, "human:sam", t.id, { labels: ["docs"] });
  assert.deepEqual(await sim.nextStart("2m"), [t.id]);
  const epoch = sim.get(t.id).claim_epoch;
  requests.insert(sim.db, { at: nowMs() + 1000, seq: 1, harness: "claude", ticket: t.id, epoch, input: o.tokens ?? 100_000, output: 0 });
  sim.advance("20m");
  sim.end(t.id, o.why ? { exit: 1, why: o.why, ms: 60_000 } : { done: true });
  if (o.why) sim.cancel(t.id);
  sim.advance("1m");
  return t.id;
}

export default {
  id: "challenger-held-counted",
  incident:
    "2026-12-14: an A/B test's challenger connection hit its usage limit; the tickets it was given fell back to the first configuration but were still counted as the challenger's runs and its spend, so the exploration budget read as blown and nothing was tested.",
  start: {
    start: "2026-12-14T17:00:00Z",
    maxWorkers: 1,
    // The coder tries Opus first; research runs on OpenRouter, so that connection has use of its own.
    routes: { coder: [OPUS, PI], researcher: [PI] },
    catalog: { models: { [PI]: { enabled: true } } },
  },
  async run(sim) {
    chance.draw = () => 0;
    try {
      for (let i = 0; i < 3; i++) assert.equal(routeOf(sim, await docs(sim, { research: true, tokens: 1_000_000 })), PI);
      for (let i = 0; i < MIN_JUDGED; i++) assert.equal(routeOf(sim, await docs(sim)), OPUS);

      // With a baseline, the test starts and the challenger takes the next ticket, which meets OpenRouter's limit.
      const limited = await docs(sim, { why: LIMIT });
      assert.equal(routeOf(sim, limited), PI);
      const [exp] = runningExperiments(sim.db);
      assert.ok(exp, "the test is running");

      // While OpenRouter is held, new tickets run on the first configuration, and none is given to the challenger.
      const fell: string[] = [];
      for (let i = 0; i < 3; i++) fell.push(await docs(sim));
      for (const id of fell) {
        assert.equal(routeOf(sim, id), OPUS);
        assert.deepEqual(
          starts(sim, id).filter((s) => s.arm === "challenger"),
          [],
          "a ticket the challenger can't run isn't assigned to it",
        );
      }
      assert.deepEqual(
        explorationUse(sim.db).map((u) => [u.account, u.tokens]),
        [["pi/openrouter", 100_000]],
        "the exploration budget is charged only what ran on the challenger",
      );
      const s = standings(sim.db, exp.experiment);
      assert.equal(s.challenger.runs, 1, "only the run that really ran on the challenger counts for it");
      assert.equal(s.incumbent.runs, fell.length);

      // The limit resets: the challenger gets work again, inside a budget nothing spent on its behalf.
      sim.advance("8h");
      const after = await docs(sim);
      assert.equal(routeOf(sim, after), PI);
      assert.deepEqual(
        starts(sim, after).map((x) => x.arm),
        ["challenger"],
      );
    } finally {
      chance.draw = Math.random;
    }
  },
} satisfies Incident;
