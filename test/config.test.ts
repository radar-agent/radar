// config.json (src/lib/config.ts): reading and writing are different contracts. A reader takes the settings it knows
// and passes over the rest, since a newer Radar (or one on another branch) may have written them while this one runs;
// a writer refuses a setting that doesn't exist, and keeps the ones it doesn't know in the file.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { ConfigError, followConfig, ignoredSettings, loadConfig, patchConfig } from "../src/lib/config.ts";
import type { Home } from "../src/lib/home.ts";
import { type World, world } from "./helpers.ts";

let w: World;
let home: Home;
beforeEach(() => {
  w = world();
  home = w.home;
});
afterEach(() => w.cleanup());

const file = () => join(home.root, "config.json");
const write = (o: object) => writeFileSync(file(), `${JSON.stringify(o, null, 2)}\n`);

/** What `fn` writes to stderr, which it doesn't reach. */
function stderrOf(fn: () => void): string {
  const was = process.stderr.write;
  let said = "";
  process.stderr.write = ((s: string | Uint8Array) => {
    said += String(s);
    return true;
  }) as typeof process.stderr.write;
  try {
    fn();
  } finally {
    process.stderr.write = was;
  }
  return said;
}

test("a setting this Radar doesn't know is passed over, with one warning a process, and the rest still apply", () => {
  write({ maxWorkers: 5, futureStyle: "paper" });
  let first: ReturnType<typeof loadConfig> | undefined;
  const said = stderrOf(() => {
    first = loadConfig(home);
    loadConfig(home);
    loadConfig(home);
  });
  assert.equal(first?.maxWorkers, 5, "the settings it knows apply");
  assert.equal("futureStyle" in (first ?? {}), false, "the one it doesn't isn't in the config it hands out");
  assert.equal(said.match(/futureStyle/g)?.length, 1, `warned once: ${said}`);
  assert.match(said, /doesn't know/);
  assert.deepEqual(ignoredSettings(home), ["futureStyle"], "radar doctor can name it");
});

test("a long-running process follows a change to a file that also has a newer Radar's settings", async () => {
  write({ maxWorkers: 2 });
  const cfg = { ...loadConfig(home) };
  let seen = followConfig(home, cfg, 0);
  await new Promise((r) => setTimeout(r, 15));
  write({ maxWorkers: 4, laterSetting: true });
  let failed = "";
  stderrOf(() => {
    seen = followConfig(home, cfg, seen, (e) => (failed = e.message));
  });
  assert.equal(failed, "");
  assert.equal(cfg.maxWorkers, 4);
});

test("writing refuses a setting that doesn't exist, and keeps the ones a newer Radar wrote", () => {
  write({ maxWorkers: 2, laterSetting: { on: true } });
  stderrOf(() => {
    assert.throws(
      () => patchConfig(home, { noSuchSetting: 1 } as never),
      (e: Error) => {
        assert.ok(e instanceof ConfigError);
        assert.match(e.message, /unknown setting noSuchSetting/);
        return true;
      },
    );
    assert.equal("noSuchSetting" in JSON.parse(readFileSync(file(), "utf8")), false, "nothing was written");
    patchConfig(home, { maxWorkers: 6 });
  });
  const saved = JSON.parse(readFileSync(file(), "utf8")) as Record<string, unknown>;
  assert.equal(saved.maxWorkers, 6);
  assert.deepEqual(saved.laterSetting, { on: true }, "an older Radar's write doesn't drop a newer one's setting");
});
