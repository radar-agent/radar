// How a command line's words and flags are read (src/lib/argv.ts): a flag's value is the word after it, even prose that
// starts with `--`; only a word shaped like a flag (`--name`, `--name=value`) starts a new one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isFlag, parse } from "../src/lib/argv.ts";

test("a value that starts with -- is still the value of the flag before it", () => {
  const a = parse(["flow", "edit", "triage-inbox", "--why", "--input now arrives typed, so compare it as a bool", "--draft"]);
  assert.deepEqual(a.pos, ["flow", "edit", "triage-inbox"]);
  assert.deepEqual(a.flags.get("why"), ["--input now arrives typed, so compare it as a bool"]);
  assert.deepEqual(a.flags.get("draft"), ["true"]);
  assert.deepEqual(parse(["--why", "--", "x"]).flags.get("why"), ["true"], "a bare -- still ends the flags");
  assert.deepEqual(parse(["--why", "--draft"]).flags.get("why"), ["true"], "a word shaped like a flag is one");
  assert.deepEqual(parse(["--why=--draft"]).flags.get("why"), ["--draft"], "--flag=value keeps any value");
  assert.ok(isFlag("--base") && isFlag("--base=2") && isFlag("--dry_run"));
  assert.ok(!isFlag("--input now") && !isFlag("--") && !isFlag("---x") && !isFlag("--é"));
});
