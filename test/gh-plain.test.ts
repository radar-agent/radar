// Every gh command Radar reads gets plain output, whatever CLICOLOR_FORCE or GH_FORCE_TTY say, and an answer it can't
// read is a GitHubError saying so.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { StillRunning } from "../src/forge/forge.ts";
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

test("a re-run GitHub refuses waits for the run to end only when it's still going, and the rest are re-run", () => {
  /** A gh that refuses to re-run runs 7 and 8, whose status is `status`. */
  const gh = (status: string) => {
    const bin = join(dir, "gh");
    writeFileSync(
      bin,
      `#!/bin/sh
case "$*" in
  "run rerun 7 "*|"run rerun 8 "*) echo "run cannot be rerun; This workflow is already running" >&2; exit 1 ;;
  "run rerun "*) exit 0 ;;
  "api -X GET repos/acme/app/actions/runs/"*) echo '{"status":"${status}"}' ;;
  *) echo "not expected: $*" >&2; exit 1 ;;
esac
`,
    );
    chmodSync(bin, 0o755);
    return new GhCli({ bin });
  };
  const pr = { owner: "acme", name: "app", number: 1 };
  const failed = [7, 8, 9].map((run) => ({
    name: `job-${run}`,
    state: "fail" as const,
    url: `https://github.com/acme/app/actions/runs/${run}/job/1`,
  }));
  assert.throws(
    () => gh("in_progress").rerunFailed(pr, failed),
    (e) => {
      assert.ok(e instanceof StillRunning);
      assert.deepEqual(e.reran, ["9"]);
      assert.deepEqual(
        e.waiting.map((c) => c.name),
        ["job-7", "job-8"],
      );
      return true;
    },
  );
  assert.throws(
    () => gh("completed").rerunFailed(pr, failed),
    (e) => e instanceof GitHubError && /rerun 7: run cannot be rerun/.test(e.message),
    "a refusal for any other reason is GitHub's answer",
  );
  assert.deepEqual(gh("completed").rerunFailed(pr, failed.slice(2)), ["9"]);
});

test("an answer gh printed that isn't JSON is a GitHubError naming it, not a crash on a missing field", () => {
  const gh = new GhCli({ bin: fakeGh("Welcome to GitHub CLI!") });
  assert.throws(
    () => gh.repoForPr("acme", "app", "radar/feature"),
    (e) => e instanceof GitHubError && /no data Radar could read/.test(e.message),
  );
});
