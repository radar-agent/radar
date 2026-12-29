import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { SESSION_TABS } from "../src/herdr/session.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { RESTART_EXIT, restartLoop, STABLE_MS, TERMINATED_EXIT, watchCode } from "../src/lib/restart.ts";

import { BIN } from "../src/lib/self.ts";
import { world } from "./helpers.ts";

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

/** Runs the tab's loop over a process whose runs exit with `codes`, in turn; returns the runs, and the waits between. */
function looped(codes: number[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "radar-restart-"));
  try {
    writeFileSync(join(dir, "sleep"), '#!/bin/sh\necho "wait $1"\n', { mode: 0o755 });
    writeFileSync(
      join(dir, "run"),
      '#!/bin/sh\nn=$(cat "$F" 2>/dev/null || echo 1); echo $((n+1)) > "$F"; echo "run $RADAR_RESTARTS"; exit $(echo $CODES | cut -d" " -f$n)\n',
      { mode: 0o755 },
    );
    const env = { ...process.env, F: join(dir, "n"), CODES: codes.join(" "), PATH: `${dir}${delimiter}${process.env.PATH}` };
    return execFileSync("sh", ["-c", restartLoop("run")], { encoding: "utf8", env })
      .trim()
      .split("\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the workspace's conductor, hub and UI tabs start their process again for new code, a crash or a kill, and leave it stopped by Ctrl-C", () => {
  const tabs = SESSION_TABS("radar", { hub: true });
  const command = (label: string) => tabs.find((t) => t.label === label)?.command ?? "";
  for (const label of ["conductor", "hub"]) assert.equal(command(label), restartLoop(`radar ${label}`));
  assert.doesNotMatch(command("radar"), /while/, "the conversation is never restarted under the person");
  assert.match(command("ui"), /ui --open;.* ui; done$/, "the browser opens once, not on each restart");
  assert.deepEqual(looped([RESTART_EXIT, RESTART_EXIT, 0]), ["run 1", "run 1", "run 1"], "new code: at once");
  assert.deepEqual(looped([TERMINATED_EXIT, 137, 1, 0]), ["run 1", "wait 5", "run 1", "wait 5", "run 1", "wait 5", "run 1"]);
  assert.deepEqual(looped([130]), ["run 1"], "Ctrl-C");
  assert.deepEqual(looped([129]), ["run 1"], "its tab closed");
});

test("a conductor that something else terminates says so and exits for its tab to start it again; Ctrl-C ends it", async () => {
  const w = world();
  try {
    for (const [signal, code] of [
      ["SIGTERM", TERMINATED_EXIT],
      ["SIGINT", 0],
    ] as const) {
      const p = spawn(process.execPath, [BIN, "conductor"], { env: { ...process.env, RADAR_HOME: w.home.root }, stdio: "ignore" });
      const ended = new Promise<number | null>((r) => p.on("exit", (c) => r(c)));
      const beat = join(w.home.root, "conductor.json");
      for (let i = 0; i < 600 && !existsSync(beat); i++) await new Promise((r) => setTimeout(r, 100));
      p.kill(signal);
      assert.equal(await ended, code, signal);
      assert.equal(existsSync(beat), false, "it stopped in good order");
    }
  } finally {
    w.cleanup();
  }
});
