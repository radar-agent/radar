// How a command line's words and flags are read (src/lib/argv.ts): a flag's value is the word after it, even prose that
// starts with `--`; only a word shaped like a flag (`--name`, `--name=value`) starts a new one, unless the flag before
// it takes a value whatever it looks like (a prose flag, or one the command declares as text).
import assert from "node:assert/strict";
import { test } from "node:test";
import { textWords } from "../src/cli/command.ts";
import { commands } from "../src/cli/commands/index.ts";
import { argsProblem, argvOf, tooledNamed } from "../src/cli/tooled.ts";
import { isFlag, parse } from "../src/lib/argv.ts";

test("a value that starts with -- is still the value of the flag before it", () => {
  const a = parse(["flow", "edit", "triage-inbox", "--why", "--input now arrives typed, so compare it as a bool", "--draft"]);
  assert.deepEqual(a.pos, ["flow", "edit", "triage-inbox"]);
  assert.deepEqual(a.flags.get("why"), ["--input now arrives typed, so compare it as a bool"]);
  assert.deepEqual(a.flags.get("draft"), ["true"]);
  assert.deepEqual(parse(["--why", "--", "x"]).flags.get("why"), ["true"], "a bare -- still ends the flags");
  assert.deepEqual(parse(["--json", "--draft"]).flags.get("json"), ["true"], "a word shaped like a flag is one");
  assert.deepEqual(parse(["--why=--draft"]).flags.get("why"), ["--draft"], "--flag=value keeps any value");
  assert.ok(isFlag("--base") && isFlag("--base=2") && isFlag("--dry_run"));
  assert.ok(!isFlag("--input now") && !isFlag("--") && !isFlag("---x") && !isFlag("--é"));
});

test("a prose flag, or one a command declares as text, takes the next word whatever it looks like", () => {
  for (const [argv, flag, value] of [
    [["--why", "--force"], "why", "--force"],
    [["--brief", "--foo"], "brief", "--foo"],
    [["--why", "--x=y z"], "why", "--x=y z"],
    [["--handoff", "--repo=evil"], "handoff", "--repo=evil"],
  ] as const) {
    const a = parse([...argv]);
    assert.deepEqual(a.flags.get(flag), [value], argv.join(" "));
    assert.equal(a.flags.size, 1, `${argv.join(" ")}: no flag of its own`);
  }
  assert.deepEqual(parse(["--unshipped", "--x"]).flags.get("x"), ["true"], "undeclared: a word shaped like a flag is one");
  assert.deepEqual(parse(["--unshipped", "--x"], { values: new Set(["unshipped"]) }).flags.get("unshipped"), ["--x"]);
  // The policy reads the same words as text: what the command takes as a value is never judged as a flag.
  const words = ["status", "rd-abcdef", "done", "--unshipped", "--force", "--why", "--no-verify"];
  assert.deepEqual(
    textWords(commands(), words).flatMap((t, i) => (t ? [words[i]] : [])),
    ["--force"],
    "--unshipped is status's declared text",
  );
});

test("a tool call's arguments are only the command's own: a name can't add a flag", () => {
  const note = tooledNamed("note");
  assert.ok(note);
  assert.match(argsProblem(note, { id: "rd-aaaaaa", text: "x", "status=done --force": "1" }) ?? "", /takes no "status=done --force"/);
  assert.match(argsProblem(note, { id: "rd-aaaaaa", text: "x", force: true }) ?? "", /takes no "force"/);
  assert.equal(argsProblem(note, { id: "rd-aaaaaa", text: "--force was the wrong call" }), null);
  assert.throws(() => argvOf(note, { id: "rd-aaaaaa", text: "x", "a b": "1" }), /has no argument/);
  // A value that starts with -- round-trips as the value: a word after `--`, or a flag's `--name=value`.
  const a = parse(argvOf(note, { id: "rd-aaaaaa", text: "--force" }));
  assert.ok(a.pos.includes("--force") && !a.flags.has("force"));
  const status = tooledNamed("status");
  if (status?.tool.params && "why" in ((status.tool.params as { properties?: object }).properties ?? {})) {
    const b = parse(argvOf(status, { id: "rd-aaaaaa", status: "done", why: "--force" }));
    assert.deepEqual(b.flags.get("why"), ["--force"]);
  }
});
