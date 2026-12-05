// A worker's `radar pr create` failed with "Cannot read properties of undefined (reading 'repository')": its terminal
// exported CLICOLOR_FORCE, so gh coloured the JSON it printed, Radar couldn't parse it, and read a field of nothing.
// Now every gh command Radar reads gets plain output, and an answer it can't read is a GitHubError saying so.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { GhCli, GitHubError, plainGh } from "../src/forge/github/github.ts";

const REPO = { data: { repository: { id: "R_1", defaultBranchRef: { name: "main" }, pullRequests: { nodes: [] } } } };
let dir: string;
let saved: NodeJS.ProcessEnv;

/** A gh that colours its output whenever gh would (CLICOLOR_FORCE other than 0, or GH_FORCE_TTY), else prints `out`. */
function fakeGh(out: string): string {
  const bin = join(dir, "gh");
  writeFileSync(
    bin,
    `#!/bin/sh
if [ -n "$GH_FORCE_TTY" ] || { [ -n "$CLICOLOR_FORCE" ] && [ "$CLICOLOR_FORCE" != "0" ]; }; then
  printf '\\033[1;37m{\\033[m\\n  \\033[1;34m"data"\\033[m: {}}\\n'
  exit 0
fi
cat <<'JSON'
${out}
JSON
`,
  );
  chmodSync(bin, 0o755);
  return bin;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "radar-gh-"));
  saved = { ...process.env };
});
afterEach(() => {
  process.env = saved;
  rmSync(dir, { recursive: true, force: true });
});

test("gh is read plainly when the terminal forces colour", () => {
  process.env.CLICOLOR_FORCE = "1";
  process.env.GH_FORCE_TTY = "1";
  const gh = new GhCli({ bin: fakeGh(JSON.stringify(REPO)) });
  assert.deepEqual(gh.repoForPr("acme", "app", "radar/feature"), { id: "R_1", defaultBranch: "main", open: null });
  const env = plainGh();
  assert.equal(env.GH_FORCE_TTY, undefined);
  assert.equal(env.CLICOLOR_FORCE, "0");
});

test("an answer gh printed that isn't JSON is a GitHubError naming it, not a crash on a missing field", () => {
  const gh = new GhCli({ bin: fakeGh("Welcome to GitHub CLI!") });
  assert.throws(
    () => gh.repoForPr("acme", "app", "radar/feature"),
    (e) => e instanceof GitHubError && /no data Radar could read/.test(e.message),
  );
});
