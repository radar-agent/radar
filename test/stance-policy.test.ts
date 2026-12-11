import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { handleHook } from "../src/hook/hook.ts";
import { APP_ROOT } from "../src/lib/home.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { decide, normalize } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { classify, stanceHint } from "../src/stance/classify.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

describe("reading intent", () => {
  const kind = (s: string) => classify(s).kind;
  test("rulings need permanence or a decision", () => {
    assert.equal(kind("From now on, always use pnpm in this repo."), "ruling");
    assert.equal(kind("We're going with Postgres."), "ruling");
    assert.equal(kind("Never push to main directly."), "ruling");
  });
  test("hedged ideas are suggestions, even with 'always' in them", () => {
    assert.equal(kind("Maybe we should always squash commits?"), "suggestion");
    assert.equal(kind("What if we cached the results?"), "suggestion");
    assert.equal(kind("I think we should split this module."), "suggestion");
  });
  test("requests and imperatives are instructions; questions are questions", () => {
    assert.equal(kind("Fix the failing test in auth.spec.ts"), "instruction");
    assert.equal(kind("Can you add a retry to the upload?"), "instruction");
    assert.equal(kind("Why is the build slow?"), "question");
  });
  test("a mixed message takes its strongest kind and hints only what matters", () => {
    const c = classify("Add the endpoint. Maybe use zod for validation. Going forward, always add an OpenAPI entry.");
    assert.equal(c.kind, "ruling");
    const hint = stanceHint(c);
    assert.match(hint, /standing ruling/);
    assert.match(hint, /suggestion, not a ruling/);
    assert.equal(stanceHint(classify("Fix the test")), "", "plain instructions cost no tokens");
  });
});

describe("the policy engine", () => {
  const coder = () => loadRole(w.home, "coder");
  const bash = (command: string, cwd = "/tmp/slot") => ({ tool: "bash" as const, name: "Bash", input: { command }, cwd });
  test("pool invariants and outbound actions are enforced for every harness", () => {
    for (const cmd of [
      "git worktree add ../x",
      "git clone https://github.com/a/b",
      "git push origin HEAD",
      "gh pr create --fill",
      "rm -rf node_modules",
      "curl -X POST https://api.example.com -d @x",
      "cat .env",
      "radar patch config config --maxWorkers 9",
    ])
      assert.equal(decide(bash(cmd), coder(), w.home).allow, false, cmd);
    for (const cmd of [
      "git commit -am wip",
      "pnpm test",
      "rm -rf dist",
      "curl https://example.com",
      "curl -X POST http://localhost:3000/x -d a",
    ])
      assert.equal(decide(bash(cmd), coder(), w.home).allow, true, cmd);
  });
  test("autonomy (docs/plans/driving.md): the lead sets a stream's level, holds and resumes it; the ceiling and pins are the person's; a worker does none of it", () => {
    const lead = loadRole(w.home, "lead");
    for (const cmd of [
      'radar stream set ui --autonomy 1 --why "the person wants each wave"',
      'radar stream hold ui --why "waiting on design" --until 2026-12-10',
      "radar stream resume ui",
      'radar stream set general --autonomy 0 --why "quiet"',
      'radar stream set ui --goal "Ship it" --milestone "Header"',
    ]) {
      assert.equal(decide(bash(cmd), lead, w.home).allow, true, `lead: ${cmd}`);
      assert.equal(decide(bash(cmd), coder(), w.home).allow, false, `coder: ${cmd}`);
    }
    for (const cmd of [
      "radar stream set ui --autonomy-max 4",
      "radar stream set ui --pin",
      "radar stream set ui --unpin",
      "radar stream new ui --autonomy-max 4",
      "radar patch stream ui --autonomy_max 4",
      "radar patch streams ui --pinned true",
      "radar patch config config --autonomyMax 4",
      "radar patch config config --autonomyPinned false",
    ])
      assert.equal(decide(bash(cmd), lead, w.home).allow, false, `even the lead: ${cmd}`);
  });
  test("gh may only read: a worker's GraphQL ref update reached the real repo (gh sends any call with fields as a POST)", () => {
    const writes = [
      // updateRefs mutations, one at master.
      `gh api graphql -f query='mutation($r:ID!,$b:GitObjectID!,$a:GitObjectID!){updateRefs(input:{repositoryId:$r,refUpdates:[{name:"refs/heads/master",beforeOid:$b,afterOid:$a}]}){clientMutationId}}' -f r=R_x -f b=abc -f a=def`,
      `REPO=o/r gh api graphql -F query=@mutation.graphql`,
      `gh api graphql --input q.json`,
      `gh api repos/o/r/git/refs -f ref=refs/heads/x -f sha=abc`,
      `gh api repos/o/r/issues/1/comments --field body=hi`,
      `gh api --method=PATCH repos/o/r/pulls/1 -f state=closed`,
      `gh api -XDELETE repos/o/r/git/refs/heads/x`,
      `gh pr ready 12`,
      `gh pr checkout 12`,
      `gh workflow run ci.yml`,
      `gh run rerun 99`,
      `gh label create bug`,
      `gh repo fork`,
      `gh auth token`,
      `gh pr create --fill`,
      `gh -R o/r pr merge 3`,
      `git status && /opt/homebrew/bin/gh pr merge 3`,
      `echo $(gh api graphql -f query='mutation{x}')`,
      `bash -c "gh pr merge 3"`,
      `eval 'gh api -X POST x'`,
      // Ways to add commands gh would then run: refused because they aren't reads, and kept that way.
      `gh extension install someone/gh-anything`,
      `gh alias set m 'pr merge'`,
      `gh ext install x/y`,
      // Polling GitHub: Radar already reads every PR once a minute.
      `gh run watch 5`,
      `gh pr checks 12 --watch`,
      // Reads on GitHub that write files go into the checkout only.
      `gh run download 5 -D /tmp/out`,
      `gh run download 5 --dir=../other`,
      `gh release download v1 -O ~/bin/tool`,
    ];
    for (const cmd of writes) assert.equal(decide(bash(cmd), coder(), w.home).allow, false, cmd);
    const reads = [
      `gh api graphql -f query='{ a: __type(name:"RefUpdate"){ inputFields { name } } }'`,
      `gh api graphql -f query='query($o:String!,$n:String!){repository(owner:$o,name:$n){id}}' -f o=org -f n=app`,
      `gh api repos/o/r/git/ref/heads/master --jq .object.sha`,
      `gh api -X GET search/issues -f q=is:open`,
      `gh pr view 12 --json title,body`,
      `gh pr checks 12`,
      `gh pr diff 12 | head`,
      `gh run view 5 --log-failed`,
      `gh -R o/r issue list --state open`,
      `gh search prs radar`,
      `gh auth status`,
      `gh --version`,
      `git commit -m "docs: workers never gh pr merge"`,
      // What the lead reads: timelines and events with -q, job logs, checks, GraphQL with variables and no -X GET.
      `gh api repos/o/r/issues/12/timeline -q '.[].event'`,
      `gh api repos/o/r/events --jq '.[0]'`,
      `gh api repos/o/r/actions/jobs/77/logs`,
      `gh run view 5 --log-failed`,
      `gh pr checks 12 --json name,state`,
      `gh api graphql -f query='{ viewer { login } }'`,
      `gh api graphql -F n=5 -f query='query($n:Int!){viewer{repositories(first:$n){nodes{name}}}}'`,
      // Harmless reads that must not cost a worker a turn.
      `gh pr status`,
      `gh repo view o/r`,
      `gh release view v1`,
      `gh release list`,
      `gh workflow view ci.yml`,
      `gh workflow list`,
      `gh run download 5 -D artifacts`,
      `gh run download 5`,
    ];
    for (const cmd of reads) assert.equal(decide(bash(cmd), coder(), w.home).allow, true, cmd);
  });
  test("the rules judge what runs, not text being written: a note that mentions `git push` isn't a push", () => {
    const lead = loadRole(w.home, "lead");
    const text = [
      `cat > notes.md <<'EOF'\nNever git push from a checkout; radar land puts work on its trunk.\nEOF`,
      `radar create note --id push-rule --title "No git push" --body "$(cat <<'EOF'\nRadar runs git push itself.\nEOF\n)"`,
      `radar create note --id x --body 'workers never git push or gh pr create'`,
      `git commit -m "docs: say why agents never git push"`,
      `tee brief.md <<EOF\nthe old flow ran git push --force\nEOF`,
    ];
    for (const cmd of text) assert.equal(decide(bash(cmd), lead, w.home).allow, true, cmd);
    // In Radar's home, where `> 0` would be a write the lead may not make: Python's `>` isn't a redirection.
    const py = `curl -s https://example.test/x.json | python3 - <<'EOF'\nimport json, sys\nfor i, r in enumerate(json.load(sys.stdin)):\n    if i>0: print(r)\nEOF`;
    assert.equal(decide(bash(py, w.home.root), lead, w.home).allow, true, py);
    const runs = [
      `bash <<'EOF'\ngit push origin HEAD\nEOF`, // a heredoc fed to a shell is code
      `python3 <<EOF\nprint("$(git push origin HEAD)")\nEOF`, // an unquoted delimiter expands, whatever reads it
      `cat <<EOF\n$(git push origin HEAD)\nEOF`, // an unquoted delimiter expands
      `radar create note --body "$(git push origin HEAD)"`, // so does a double-quoted value
      `git commit -m "fix" && git push`, // the text is blanked, the command after it isn't
      `radar create note --title x 'git push'`, // not a prose flag's value
      `sh -c 'git push'`,
    ];
    for (const cmd of runs) assert.equal(decide(bash(cmd), coder(), w.home).allow, false, cmd);
    assert.equal(
      decide(bash(`git commit -m "x\n\nCo-Authored-By: Claude <noreply@anthropic.com>"`), coder(), w.home).allow,
      false,
      "attribution is read in the text",
    );
  });
  test("a worker commits only on its own branch: no pointing git elsewhere, no writing refs by hand", () => {
    // Writing a commit onto main through the clone's .git.
    for (const cmd of [
      "GIT_DIR=/repo/.git git commit-tree abc -p HEAD -m x",
      "GIT_INDEX_FILE=/tmp/index git --git-dir=/repo/.git add -A",
      "git --git-dir=/repo/.git log",
      "git --work-tree=/repo status",
      "cd /x && GIT_WORK_TREE=/repo git add .",
      "git update-ref refs/heads/main abc",
      "git -C /repo update-ref HEAD abc",
      "git symbolic-ref HEAD refs/heads/main",
    ])
      assert.equal(decide(bash(cmd), coder(), w.home).allow, false, cmd);
    for (const cmd of ["git commit -m 'fix GIT_DIR handling'", "git log --oneline", "echo $GIT_DIR", "git rev-parse --git-dir"])
      assert.equal(decide(bash(cmd), coder(), w.home).allow, true, cmd);
  });
  test("agents can't write Radar's code, config or roles; they can write documents and their checkout", () => {
    const write = (p: string, cwd = join(w.home.pool, "repo", "slot-1")) =>
      decide({ tool: "write", name: "Write", input: { file_path: p }, cwd }, coder(), w.home);
    assert.equal(write(join(APP_ROOT, "src", "cli", "main.ts")).allow, false);
    assert.equal(write(join(w.home.root, "config.json")).allow, false);
    assert.equal(write(join(w.home.roles, "coder.md")).allow, false);
    assert.equal(write(join(w.home.documents, "notes.md")).allow, true);
    assert.equal(write(join(w.home.pool, "repo", "slot-1", "src", "a.ts")).allow, true);
    assert.equal(write(join(w.home.pool, "repo", "slot-2", "src", "a.ts")).allow, false, "not another worker's checkout");
    // After `cd` into a subfolder, an edit elsewhere in its own checkout is still its own.
    const sub = join(w.home.pool, "repo", "slot-1", "apps", "web");
    assert.equal(
      write(join(w.home.pool, "repo", "slot-1", "packages", "ui", "dialog.ts"), sub).allow,
      true,
      "its own checkout, from a subfolder",
    );
    assert.equal(write(join(w.home.pool, "repo", "slot-2", "packages", "ui", "dialog.ts"), sub).allow, false, "still not another's");
    assert.equal(write(join(w.home.pool, "repo", "x.ts"), join(w.home.pool, "repo")).allow, false, "nor the pool outside a checkout");
  });
  test("read-only roles' shells aren't held to an allowlist (it blocked a researcher's cd, git -C and radar --help); the rest still holds", () => {
    const researcher = loadRole(w.home, "researcher");
    for (const cmd of [
      "cd /Users/me/git/app && git fetch -q origin && git branch -a --list '*catalog*'",
      "git -C /Users/me/git/app log -1 --format='%h %s' origin/master",
      "radar --help 2>&1 | head -60",
      'radar note rd-1 "found it"',
      'radar done rd-1 --handoff "the answer"',
      'radar new "follow-up" --discovered-from rd-1',
    ])
      assert.equal(decide(bash(cmd), researcher, w.home).allow, true, cmd);
    for (const cmd of [
      "git push origin HEAD",
      "git --git-dir=/Users/me/git/app/.git log",
      "gh pr create --fill",
      "git commit -am x",
      "cat .env",
    ])
      assert.equal(decide(bash(cmd), researcher, w.home).allow, false, cmd);
    assert.equal(
      decide({ tool: "edit", name: "Edit", input: { file_path: "/tmp/x" }, cwd: "/tmp" }, loadRole(w.home, "reviewer"), w.home).allow,
      false,
      "still no Edit tool",
    );
  });
  test("both harnesses' payloads normalize to the same call", () => {
    const a = normalize("claude", { tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/x" });
    const b = normalize("pi", { tool: "bash", input: { command: "ls" }, cwd: "/x" });
    assert.deepEqual({ ...a, name: "" }, { ...b, name: "" });
  });
  test("the hook answers each harness in its own format", () => {
    const c = { home: w.home, db: w.db, log: consoleLogger("t", "off"), env: { RADAR_ROLE: "coder" } };
    const claude = JSON.parse(
      handleHook(c, "pre-tool", "claude", JSON.stringify({ tool_name: "Bash", tool_input: { command: "git push" }, cwd: "/tmp" })),
    );
    assert.equal(claude.hookSpecificOutput.permissionDecision, "deny");
    const pi = JSON.parse(handleHook(c, "pre-tool", "pi", JSON.stringify({ tool: "bash", input: { command: "git push" }, cwd: "/tmp" })));
    assert.equal(pi.block, true);
    assert.equal(
      handleHook(c, "pre-tool", "claude", JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/tmp" })),
      "",
    );
    // A person typing (the lead's session) is read for rulings; each harness hears the hint in its own format.
    const lead = { ...c, env: { RADAR_ROLE: "lead" } };
    assert.match(handleHook(lead, "prompt", "claude", JSON.stringify({ prompt: "From now on always use pnpm" })), /standing ruling/);
    assert.match(JSON.parse(handleHook(lead, "prompt", "pi", JSON.stringify({ prompt: "maybe try vitest?" }))).text, /suggestion/);
    // A one-off agent's prompt is Radar's own (a reviewer's ticket and diff): never taken for the person's ruling.
    const before = (w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'ruling_candidate'").get() as { n: number }).n;
    handleHook(
      { ...c, env: { RADAR_ROLE: "code-reviewer", RADAR_TICKET: "rd-x" } },
      "prompt",
      "pi",
      JSON.stringify({ prompt: "## Ticket rd-x\nFrom now on always use pnpm" }),
    );
    assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'ruling_candidate'").get() as { n: number }).n, before);
    const denied = w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'tool_denied'").get() as { n: number };
    assert.equal(denied.n, 2);
    // A headless worker's prompt is Radar's brief, never the person's ruling (pi sends it through the prompt hook).
    const worker = { ...c, env: { RADAR_ROLE: "coder", RADAR_TICKET: "rd-1", RADAR_EPOCH: "1" } };
    const brief = "## Ticket rd-1\nNotes for the person about your process go in your handoff, never in it.";
    assert.equal(handleHook(worker, "prompt", "pi", JSON.stringify({ prompt: brief })), "{}");
    assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'ruling_candidate' AND ticket = 'rd-1'").get()?.n, 0);
  });
});

test("only a role that configures repos may add one (the interviewer, with the person there)", () => {
  const cmd = { tool: "bash" as const, name: "Bash", input: { command: "radar repo add ~/code/app --pool 2" }, cwd: "/tmp" };
  assert.equal(decide(cmd, loadRole(w.home, "interviewer"), w.home).allow, true);
  assert.equal(decide(cmd, loadRole(w.home, "coder"), w.home).allow, false);
  assert.equal(decide({ ...cmd, input: { command: "radar repo set app --pool 9" } }, loadRole(w.home, "interviewer"), w.home).allow, false);
});

test("who a command acts as: workers and unattended roles are agents; attended roles act for the person", async () => {
  const { actorOf } = await import("../src/cli/context.ts");
  assert.equal(actorOf({ RADAR_EPOCH: "1", RADAR_TICKET: "rd-1" }, "sam"), "agent:worker-rd-1");
  assert.equal(actorOf({ RADAR_ROLE: "reviewer" }, "sam"), "agent:reviewer");
  assert.equal(actorOf({ RADAR_ROLE: "interviewer" }, "sam"), "human:sam via interviewer");
  assert.equal(actorOf({}, "sam"), "human:sam");
});

test("a profiled home passed to a child isn't nested again", async () => {
  const { defaultHome } = await import("../src/lib/home.ts");
  const h = defaultHome({ RADAR_HOME: "/x/.radar/profiles/work", RADAR_PROFILE: "work" });
  assert.equal(h.root, "/x/.radar/profiles/work");
  assert.equal(defaultHome({ RADAR_HOME: "/x/.radar", RADAR_PROFILE: "work" }).root, "/x/.radar/profiles/work");
});

test("AI attribution in commits is refused unless the config allows it, on every harness", async () => {
  const coder = loadRole(w.home, "coder");
  const commit = (msg: string) => ({
    tool: "bash" as const,
    name: "Bash",
    input: { command: `git commit -m "Fix sum\n\n${msg}"` },
    cwd: "/tmp",
  });
  assert.equal(decide(commit("Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"), coder, w.home).allow, false);
  assert.equal(decide(commit("🤖 Generated with [Claude Code](https://claude.com/claude-code)"), coder, w.home).allow, false);
  assert.equal(decide(commit("Co-Authored-By: Sam Lee <sam@example.com>"), coder, w.home).allow, true, "people can still co-author");
  assert.equal(decide(commit("Co-Authored-By: Claude <noreply@anthropic.com>"), coder, w.home, { attribution: true }).allow, true);
  const { claudeHookSettings } = await import("../src/harness/claude/index.ts");
  assert.equal((claudeHookSettings() as { attribution?: boolean }).attribution, false);
  assert.match(
    JSON.stringify((claudeHookSettings() as { hooks: { Stop: unknown } }).hooks.Stop),
    /hook stop --harness claude/,
    "the lead's news at its turn's end",
  );
  assert.equal("attribution" in claudeHookSettings({ attribution: true }), false);
  // Claude Code's own memory stays off: what agents learn goes in Radar's, which every harness reads.
  assert.equal((claudeHookSettings() as { autoMemoryEnabled?: boolean }).autoMemoryEnabled, false);
});
