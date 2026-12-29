// `radar deps -- <command>`: one install or image build with the registry credentials Radar holds, which reach that
// command only and never its output.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { parse } from "../src/cli/args.ts";
import deps from "../src/cli/commands/deps.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { setKnown } from "../src/lib/redact.ts";
import { printed, type World, world } from "./helpers.ts";

let w: World;
const env = { ...process.env };
const TOKEN = "packages-read-4242";
beforeEach(() => {
  w = world();
  const bin = join(w.dir, "bin");
  mkdirSync(bin);
  for (const name of ["docker", "pnpm"]) {
    writeFileSync(join(bin, name), '#!/bin/sh\necho "$*: token $GITHUB_TOKEN"\n[ "$GITHUB_TOKEN" = "$WANT" ]\n');
    chmodSync(join(bin, name), 0o755);
  }
  delete process.env.RADAR_TICKET;
  delete process.env.GITHUB_TOKEN;
  Object.assign(process.env, { PATH: `${bin}${delimiter}${env.PATH}`, WANT: TOKEN });
});
afterEach(() => {
  process.env = { ...env };
  setKnown(new Map());
  w.cleanup();
});

const run = (argv: string[]) => {
  const cfg = { ...w.cfg, registries: [{ host: "npm.pkg.example.com", tokenCommand: ["echo", TOKEN] }] };
  const c = { db: w.db, home: w.home, cfg, log: consoleLogger("t", "off"), actor: "agent:worker-x" };
  return printed(() => deps.run(c as never, parse(argv)));
};

test("an image build gets the registry's token under the name it reads, and its output never shows it", async () => {
  for (const cmd of [
    ["docker", "build", "--secret", "id=token,env=GITHUB_TOKEN", "."],
    ["pnpm", "docker:build"],
  ]) {
    const r = await run(["--env", "GITHUB_TOKEN=npm.pkg.example.com", "--", ...cmd]);
    assert.equal(r.error, undefined);
    assert.equal(r.result, 0, "the command had the token");
    assert.match(r.text, /token «GITHUB_TOKEN»|token «npm_config/);
    assert.ok(!r.text.includes(TOKEN));
  }
});

test("only an install or an image build runs with it, and a registry Radar has no token for says so", async () => {
  assert.match((await run(["--", "docker", "run", "alpine"])).error?.message ?? "", /runs a package manager .* or an image build/);
  assert.match((await run(["--", "sh", "-c", "pnpm i"])).error?.message ?? "", /runs a package manager/);
  assert.match((await run(["--env", "GITHUB_TOKEN", "--", "docker", "build", "."])).error?.message ?? "", /--env NAME=<registry>/);
  assert.match(
    (await run(["--env", "T=npm.other.example.com", "--", "docker", "build", "."])).error?.message ?? "",
    /no token for npm.other/,
  );
});
