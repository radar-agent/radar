import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SESSION_TABS } from "../src/herdr/session.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { RESTART_EXIT, restartLoop, STABLE_MS, watchCode } from "../src/lib/restart.ts";

const log = consoleLogger("test", "off");

test("a long-running process restarts on new code only once it has stayed unchanged a minute and loads", () => {
  let code = "1.0.0@100";
  let problem: string | null = null;
  let restarted = 0;
  const w = watchCode({
    what: "the conductor",
    log,
    onNew: () => restarted++,
    stamp: () => code,
    loads: () => problem,
    restarts: true,
    every: null,
  });
  assert.equal(w.look(0), false, "the code it started with");
  code = "1.0.1@200";
  assert.equal(w.look(1_000), false, "new code, just seen");
  code = "1.0.1@300";
  assert.equal(w.look(30_000), false, "still changing: an update in progress");
  assert.equal(w.look(30_000 + STABLE_MS - 1), false);
  problem = "SyntaxError: Unexpected token";
  assert.equal(w.look(30_000 + STABLE_MS), false, "new code that doesn't load: it stays on what it runs");
  assert.equal(w.look(40_000 + STABLE_MS), false, "and doesn't try the same code again");
  assert.equal(restarted, 0);
  problem = null;
  code = "1.0.1@400";
  w.look(50_000 + STABLE_MS);
  assert.equal(w.look(50_000 + 2 * STABLE_MS), true, "fixed, unchanged a minute, and it loads: restart");
  assert.equal(restarted, 1);
  assert.equal(w.look(60_000 + 2 * STABLE_MS), false, "once");
});

test("started outside a tab that restarts it, it says once that it runs old code, and keeps running", () => {
  let code = "1.0.0@100";
  let restarted = 0;
  const w = watchCode({
    what: "the hub",
    log,
    onNew: () => restarted++,
    stamp: () => code,
    loads: () => null,
    restarts: false,
    every: null,
  });
  code = "1.0.1@200";
  w.look(0);
  assert.equal(w.look(STABLE_MS), false);
  assert.equal(restarted, 0);
});

test("the workspace's conductor, hub and UI tabs start their process again when it exits for new code, and only then", () => {
  const tabs = SESSION_TABS("radar", { hub: true });
  for (const label of ["conductor", "hub", "ui"])
    assert.match(tabs.find((t) => t.label === label)?.command ?? "", new RegExp(`while \\[ \\$\\? -eq ${RESTART_EXIT} \\]`), label);
  assert.doesNotMatch(
    tabs.find((t) => t.label === "radar")?.command ?? "",
    /while/,
    "the conversation is never restarted under the person",
  );
  assert.match(tabs.find((t) => t.label === "ui")?.command ?? "", /ui --open;.* ui; done$/, "the browser opens once, not on each restart");
  // The loop itself: a run that exits 75 runs again; any other exit ends it.
  const dir = mkdtempSync(join(tmpdir(), "radar-restart-"));
  try {
    const run = `sh -c 'n=$(cat "$F" 2>/dev/null || echo 0); echo $((n+1)) > "$F"; echo "run $n $RADAR_RESTARTS"; [ $n -lt 2 ] && exit 75 || exit 0'`;
    const out = execFileSync("sh", ["-c", restartLoop(run)], { encoding: "utf8", env: { ...process.env, F: join(dir, "n") } });
    assert.deepEqual(out.trim().split("\n"), ["run 0 1", "run 1 1", "run 2 1"]);
  } finally {
    rmSync(join(dir, "n"), { force: true });
    rmdirSync(dir);
  }
});
