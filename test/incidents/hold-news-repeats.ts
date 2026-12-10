import assert from "node:assert/strict";
import { situation } from "../../src/context/situation.ts";
import { leadEvents } from "../../src/lead/wake.ts";
import type { Incident } from "../sim.ts";

const LIMIT = "You've hit your 5-hour limit · resets 2:30pm (America/Los_Angeles)";
const CAP = "You hit your spend cap set in your workspace. Increase your spend cap to continue.";
const CLAUDE = "claude/subscription/opus";
const CODEX = "codex/subscription/gpt-6.2-sol";
const PI = "pi/openrouter/deepseek/deepseek-v4.1-flash";

export default {
  id: "hold-news-repeats",
  incident:
    "2026-12-10: Claude's 5-hour limit was announced to the lead again each time another worker died on it, and the briefing said only the newest hold (codex's spend cap) stopped every worker, blamed on agents dying within seconds, while two Claude workers had run 30 minutes each and work went on on pi.",
  start: {
    start: "2026-12-10T19:40:00Z",
    routes: { "*": [CLAUDE, CODEX, PI] },
    catalog: { models: { [CODEX]: { enabled: true }, [PI]: { enabled: true } } },
  },
  async run(sim) {
    for (const i of [1, 2, 3]) sim.ticket(`work ${i}`);
    const first = await sim.nextStart();
    assert.equal(first.length, 3);
    const [a, b, c] = first as [string, string, string];
    const routeOf = (id: string) =>
      (sim.db.prepare("SELECT route FROM workers WHERE ticket = ? ORDER BY epoch DESC LIMIT 1").get(id) as { route: string }).route;
    const cursor = sim.db.prepare("SELECT MAX(seq) AS s FROM events").get() as { s: number };

    // 32 minutes in, the first Claude worker hits the limit, having spent $12.93; the conductor holds Claude.
    sim.advance("32m");
    sim.end(a, { exit: 1, why: LIMIT, ms: 1_951_497, usd: 12.93 });
    // Its work restarts on codex, which is over its spend cap at once.
    const onCodex = await sim.tick();
    assert.deepEqual(onCodex.map(routeOf), [CODEX]);
    for (const id of onCodex) sim.end(id, { exit: 1, why: CAP, ms: 6_069 });
    await sim.tick();
    // Eight minutes later another Claude worker dies on the same limit, and a third after it.
    sim.advance("8m");
    sim.end(b, { exit: 1, why: LIMIT, ms: 2_400_000, usd: 9.5 });
    await sim.tick();
    sim.advance("1m");
    sim.end(c, { exit: 1, why: LIMIT, ms: 2_460_000, usd: 4.1 });
    await sim.tick();

    const held = (
      sim.db.prepare("SELECT payload FROM events WHERE kind = 'workers_held' AND seq > ?").all(cursor.s) as { payload: string }[]
    ).map((r) => JSON.parse(r.payload) as { account: string });
    assert.ok(held.filter((h) => h.account === "claude/subscription").length > 1, "each death extends Claude's hold in the log");

    // The lead hears of each connection's hold once.
    const news = leadEvents(sim.db, cursor.s).items.map((i) => i.text);
    const claudeNews = news.filter((t) => t.startsWith("claude/subscription hit a usage limit"));
    assert.equal(claudeNews.length, 1, `Claude's limit is news once, not per worker it stops:\n${news.join("\n")}`);
    assert.equal(news.filter((t) => t.startsWith("codex/subscription hit a usage limit")).length, 1);

    // The briefing names every held connection with its own reason, and doesn't say nothing starts.
    const brief = situation({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, available: sim.c.available });
    assert.match(brief, /claude\/subscription hit a usage limit \(You've hit your 5-hour limit.*?\): nothing starts on it until/);
    assert.match(brief, /codex\/subscription hit a usage limit \(You hit your spend cap.*?\): nothing starts on it until/);
    assert.doesNotMatch(brief, /no workers are starting/);
    assert.doesNotMatch(brief, /died within seconds/, "a usage limit isn't agents dying at start");
    assert.match(brief, /Starting now, by role: [^\n]*coder → pi\/openrouter\/deepseek\/deepseek-v4\.1-flash \(a fallback\)/);

    // And the work goes on, on pi.
    assert.deepEqual(sim.running().map(routeOf), [PI, PI, PI], "pi took all three");
  },
} satisfies Incident;
