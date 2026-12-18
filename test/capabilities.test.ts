// The sliding scale of what Radar may do on its own (src/context/capabilities.ts): one list that the lead's briefing,
// `radar autonomy`, its news and the docs all read, so a change the person makes is something Radar knows at once.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { allCapabilities, capabilityReport } from "../src/context/capabilities.ts";
import { situation } from "../src/context/situation.ts";
import { lastEventSeq } from "../src/data/queries/wake.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { loadConfig } from "../src/lib/config.ts";
import { setAutonomy } from "../src/tasks/autonomy.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

test("every capability, core's and the modules', is on the autonomy page by name, with what decides it", () => {
  const page = readFileSync(join(import.meta.dirname, "../docs/site/automation/autonomy.mdx"), "utf8");
  const ids = allCapabilities().map((c) => c.id);
  assert.ok(ids.includes("send") && ids.includes("improve"), "the modules' rows are in the list");
  for (const c of allCapabilities()) assert.ok(page.includes(c.title), `the autonomy page names "${c.title}"`);
});

test("the lead's briefing says what it may do now and what would turn on the rest", () => {
  const brief = situation(w);
  assert.match(
    brief,
    /What you may do on your own \(radar autonomy explains each.*\): plan and queue work yourself; start the work you queue/,
  );
  assert.match(
    brief,
    /Not yet: grant a role more power yourself .*\(the person raises General's ceiling to 4: radar stream set general --autonomy-max 4\)/,
  );
  assert.match(capabilityReport(w), /\[off\] Grant a role more power yourself/);
});

test("the person's change to the scale is news to the lead, with what it moves; the lead's own isn't", () => {
  const before = lastEventSeq(w.db);
  setAutonomy(w, "human:sam", null, { max: 4 });
  const after = lastEventSeq(w.db);
  setAutonomy({ ...w, cfg: loadConfig(w.home) }, "agent:lead", null, { level: 2, why: "smaller batches while the person reviews" });
  const news = leadEvents(w.db, before).items.map((i) => i.text);
  assert.equal(news.length, 1, news.join("\n"));
  assert.match(news[0] as string, /the person changed General's ceiling from 3 to 4, which decides: .*grant a role more power yourself/);
  assert.ok(lastEventSeq(w.db) > after, "the lead's change was recorded, and isn't news");
  assert.match(capabilityReport({ ...w, cfg: loadConfig(w.home) }), /\[on \] Grant a role more power yourself/);
});

test("changing designed workflows follows General's ceiling: settings at 3, shape at 4", () => {
  assert.match(capabilityReport(w), /\[on \] Change the workflows you design.*\n?.*settings only, shape as a draft for the person/);
  setAutonomy(w, "human:sam", null, { max: 4 });
  assert.match(capabilityReport({ ...w, cfg: loadConfig(w.home) }), /settings and shape, at General's ceiling 4/);
  setAutonomy({ ...w, cfg: loadConfig(w.home) }, "human:sam", null, { max: 2, level: 2 });
  assert.match(capabilityReport({ ...w, cfg: loadConfig(w.home) }), /\[off\] Change the workflows you design/);
});
