// The merge order of a repo's open PRs (src/prs/order.ts), against real branches in a temp repo: what the test merges
// find, how the ready ones are ordered, and why the rest aren't.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { prOrder } from "../src/cli/commands/pr/order.ts";
import type { PrSnap } from "../src/forge/forge.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { addRepo } from "../src/pool/pool.ts";
import { mergeOrder, orderText } from "../src/prs/order.ts";
import { listPrs, syncPrs } from "../src/prs/prs.ts";
import { FakeGitHub, snap } from "./fakes.ts";
import { type World, world } from "./helpers.ts";

let w: World;
let gh: FakeGitHub;
beforeEach(() => {
  w = world();
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  gh = new FakeGitHub();
  commit("main", null, { "package.json": "a\nb\nc\nd\ne\nf\ng\nh\n", "src/x.ts": "one\n" });
});
afterEach(() => w.cleanup());

const git = (...a: string[]) => execFileSync("git", ["-C", w.upstream, ...a], { encoding: "utf8" }).trim();
/** Commits `files` on `branch` (cut from `from`, or as it is) in the upstream; returns the head. */
function commit(branch: string, from: string | null, files: Record<string, string>): string {
  git("switch", "-q", ...(from ? ["-c", branch, from] : [branch]));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(w.upstream, f)), { recursive: true });
    writeFileSync(join(w.upstream, f), text);
  }
  git("add", "-A");
  git("commit", "-qm", branch);
  const head = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  return head;
}
const pr = (n: number, files: Record<string, string>, o: Partial<PrSnap> = {}, from = "main") => {
  const headRef = `radar/b${n}`;
  gh.set(snap(n, { headRef, headSha: commit(headRef, from, files), reviewDecision: "APPROVED", ...o }));
};
const ctx = () => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), gh, slugOf: () => "acme/app" });
function order() {
  syncPrs(ctx());
  return mergeOrder(listPrs(w.db, { open: true }), { path: w.clone, fetch_remote: "origin" }, "main");
}
const numbers = (xs: { number: number }[]) => xs.map((x) => x.number);
const pkg = (first: string, last: string) => `${first}\nb\nc\nd\ne\nf\ng\n${last}\n`;

test("ready PRs: a stack from the bottom up, then small ones sharing nothing, then those sharing files, the biggest left to rebase", () => {
  pr(1, { "package.json": pkg("a1", "h") }); // shares package.json with 2 and 3
  pr(2, { "package.json": pkg("a", "h2") }); // merges cleanly with 1
  pr(3, { "package.json": pkg("a3", "h"), "src/big.ts": "x\n".repeat(50) }); // conflicts with 1, the biggest
  pr(4, { "docs/a.md": "words\n" });
  pr(5, { "src/y.ts": "y\n".repeat(20) });
  pr(6, { "src/y2.ts": "y\n" }, { baseRef: "radar/b5" }, "radar/b5"); // stacked on 5
  const before = git("for-each-ref");
  const o = order();
  assert.deepEqual(numbers(o.order), [5, 6, 4, 1, 2]);
  assert.deepEqual(
    o.rebase.map((r) => [r.number, r.after]),
    [[3, [1]]],
    "only the one it really conflicts with",
  );
  assert.deepEqual(o.order.find((x) => x.number === 6)?.files, ["src/y2.ts"], "a stacked PR's own files, not its parent's");
  const text = orderText(o);
  assert.match(text, /3\. #4 {2}Change 4 {2}· docs only/);
  assert.match(text, /5\. #2 .*shares package\.json with #1, merges cleanly/);
  assert.match(text, /#3 .*after #1/);
  assert.equal(git("for-each-ref"), before, "nothing is pushed");
  assert.equal(execFileSync("git", ["-C", w.clone, "status", "--porcelain"], { encoding: "utf8" }), "", "no checkout is touched");
});

test("what isn't ready says why: no approval (and what it will conflict with), a draft, a red check, a conflict, a stack on one of them", () => {
  pr(1, { "package.json": pkg("a1", "h") });
  pr(2, { "package.json": pkg("a2", "h") }, { reviewDecision: null });
  pr(3, { "src/c.ts": "c\n" }, { isDraft: true });
  pr(4, { "src/d.ts": "d\n" }, { checks: [{ name: "lint", state: "fail", url: null }] });
  pr(5, { "src/e.ts": "e\n" }, { mergeable: "CONFLICTING", mergeState: "DIRTY" });
  pr(6, { "src/f.ts": "f\n" }, { baseRef: "radar/b4" }, "radar/b4");
  pr(7, { "src/g.ts": "g\n" }, { baseRef: "release" });
  const o = order();
  assert.deepEqual(numbers(o.order), [1]);
  assert.deepEqual(numbers(o.needsApproval), [2]);
  assert.match(o.needsApproval[0]?.notes.join() ?? "", /will need a rebase after #1/);
  const why = Object.fromEntries(o.blocked.map((b) => [b.number, b.why]));
  assert.match(why[3] ?? "", /draft/);
  assert.match(why[4] ?? "", /failing lint/);
  assert.match(why[5] ?? "", /conflicts with main/);
  assert.match(why[6] ?? "", /stacked on #4, which isn't ready/);
  assert.equal(why[7], undefined, "another base's PR isn't listed");
});

test("PRs in the merge queue land first: the rest is tested on top of them", () => {
  pr(1, { "package.json": pkg("a1", "h") }, { queued: true });
  pr(2, { "package.json": pkg("a2", "h") });
  pr(3, { "src/y.ts": "y\n" });
  const o = order();
  assert.deepEqual(numbers(o.queued), [1]);
  assert.deepEqual(numbers(o.order), [3]);
  assert.deepEqual(
    o.rebase.map((r) => [r.number, r.after]),
    [[2, [1]]],
  );
});

test("a PR the host read as mergeable that conflicts with the base since is blocked, and one whose head is gone says so", () => {
  pr(1, { "src/x.ts": "two\n" });
  pr(2, { "src/z.ts": "z\n" }, { headSha: "0123456789012345678901234567890123456789", headRef: "radar/gone" });
  commit("main", null, { "src/x.ts": "three\n" });
  const o = order();
  assert.deepEqual(o.order, []);
  const why = Object.fromEntries(o.blocked.map((b) => [b.number, b.why]));
  assert.match(why[1] ?? "", /conflicts with main as it is now/);
  assert.match(why[2] ?? "", /isn't in the clone/);
});

test("radar pr order: asks the forge nothing, and takes an author, a base and --json", () => {
  pr(1, { "docs/a.md": "a\n" });
  pr(2, { "docs/b.md": "b\n" });
  syncPrs(ctx());
  const calls = { ...gh.calls };
  const run = (pos: string[], flags: Record<string, string> = {}) => {
    const said: string[] = [];
    const log = console.log;
    const write = process.stdout.write;
    console.log = (s: string) => said.push(s);
    process.stdout.write = ((s: string) => said.push(String(s)) > 0) as typeof write;
    try {
      prOrder(
        { ...ctx(), actor: "agent:lead" } as never,
        { pos, flags: new Map(Object.entries(flags).map(([k, v]) => [k, [v]])) } as never,
      );
    } finally {
      console.log = log;
      process.stdout.write = write;
    }
    return said.join("\n");
  };
  assert.match(run(["acme/app"]), /1\. #1 .*\n {2}2\. #2 /);
  assert.deepEqual(numbers(JSON.parse(run(["acme/app"], { json: "true", author: "me" })).order), [1, 2]);
  assert.match(run(["acme/app"], { author: "alice" }), /no open PRs into main .*by alice/);
  assert.throws(() => run(["else/where"]), /isn't one of Radar's repos/);
  assert.throws(() => run(["acme/app"], { base: "nope" }), /nope isn't on origin/);
  assert.deepEqual(gh.calls, calls);
});
