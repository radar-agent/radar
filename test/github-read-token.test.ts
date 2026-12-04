// A worker testing behaviour against the real API sent GraphQL ref updates to GitHub with the person's login. The
// policy engine now refuses gh writes in the shell, but a script an agent runs isn't a shell command, so agents read
// GitHub with a read-only token from the vault instead of the login in the keychain (src/forge/github/read-token.ts).
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { startInfo } from "../src/conductor/worker-api.ts";
import { dropAgentGithub, githubReadEnv, githubReadProblem } from "../src/forge/github/read-token.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { claim, createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

const TOKEN = "github_pat_readonlytokenvalue000000000000000000";
let w: World;
beforeEach(() => (w = world()));
afterEach(() => {
  delete process.env.RADAR_ROUTE;
  w.cleanup();
});

function start(remote: boolean) {
  const t = createTicket(w.db, "human:me", { title: "Read the PR's review threads", role: "coder" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  process.env.RADAR_ROUTE = "claude/subscription/sonnet";
  return startInfo({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off") }, t.id, epoch, {
    cwd: w.dir,
    inSlot: false,
    draftPath: "/d",
    remote,
  });
}

test("with no read-only token in the vault, agents get no GitHub token and doctor says gh can write", () => {
  assert.deepEqual(githubReadEnv(w), {});
  assert.match(githubReadProblem(w) ?? "", /can write[\s\S]*radar secret set GH_READ_TOKEN/);
  assert.equal(start(false).env.GH_TOKEN, undefined);
});

test("with one, gh and git over HTTPS to github.com use it, and the worker is told what it can't read", () => {
  setSecret(w, "human:me", "GH_READ_TOKEN", TOKEN);
  const env = githubReadEnv(w);
  assert.equal(env.GH_TOKEN, TOKEN);
  // git's helpers for github.com are cleared (the keychain's would hand over the person's login), then gh answers.
  assert.equal(env.GIT_CONFIG_COUNT, "2");
  assert.deepEqual([env.GIT_CONFIG_KEY_0, env.GIT_CONFIG_VALUE_0], ["credential.https://github.com.helper", ""]);
  assert.deepEqual([env.GIT_CONFIG_KEY_1, env.GIT_CONFIG_VALUE_1], ["credential.https://github.com.helper", "!gh auth git-credential"]);
  assert.equal(githubReadProblem(w), null);
  const s = start(false);
  assert.equal(s.env.GH_TOKEN, TOKEN);
  assert.match(s.system, /## GitHub\n`gh` reads GitHub with a read-only token[\s\S]*radar pr show/);
  assert.ok(Object.values(s.secrets).includes(TOKEN), "the token is redacted from the worker's output like any secret");
});

test("a worker machine gets no GitHub token at all, and an empty setting turns it off", () => {
  setSecret(w, "human:me", "GH_READ_TOKEN", TOKEN);
  const remote = start(true);
  assert.equal(remote.env.GH_TOKEN, undefined);
  assert.doesNotMatch(remote.system, /## GitHub/);
  const off = { ...w, cfg: { ...w.cfg, agentGithubToken: "" } };
  assert.deepEqual(githubReadEnv(off), {});
  assert.match(githubReadProblem(off) ?? "", /agentGithubToken is empty/);
});

test("a radar command an agent runs acts with the person's login, not the agent's read-only token", () => {
  // The lead's `radar pr close` and a worker's `radar pr reply` inherited the token and their writes failed.
  setSecret(w, "human:me", "GH_READ_TOKEN", TOKEN);
  const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", GH_HOST: "github.com", ...githubReadEnv(w) };
  dropAgentGithub(env);
  assert.deepEqual(env, { PATH: "/usr/bin", GH_HOST: "github.com" });
  // Without the mark (a GH_TOKEN the person set for Radar itself), nothing is touched.
  const own: NodeJS.ProcessEnv = { GH_TOKEN: "ghp_persons_own" };
  dropAgentGithub(own);
  assert.equal(own.GH_TOKEN, "ghp_persons_own");
});
