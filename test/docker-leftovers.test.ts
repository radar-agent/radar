// What finished tickets leave in Docker (src/pool/leftovers.ts) and the variables a repo gives its agents
// (src/pool/steps.ts env).
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { consoleLogger } from "../src/lib/log.ts";
import { decide } from "../src/policy/policy.ts";
import { idsIn, sweepLeftovers } from "../src/pool/leftovers.ts";
import { lease, releaseSlot } from "../src/pool/pool.ts";
import { addRepo } from "../src/pool/repos.ts";
import { resolveEnv, validateSteps } from "../src/pool/steps.ts";
import { loadRole } from "../src/roles/roles.ts";
import { claim, createTicket, setStatus } from "../src/tasks/tickets.ts";
import { FAKE_DOCKER, type World, world } from "./helpers.ts";

let w: World;
const log = consoleLogger("t", "off");
const FILES = ["ps.jsonl", "images.jsonl", "volumes.jsonl", "rm", "rmi", "rmv", "down", "port.postgres"];
const clear = () => {
  for (const f of FILES) rmSync(join(FAKE_DOCKER, f), { force: true });
};
beforeEach(() => {
  w = world();
  clear();
});
afterEach(() => {
  clear();
  w.cleanup();
});
const jsonl = (file: string, rows: object[]) => writeFileSync(join(FAKE_DOCKER, file), rows.map((r) => JSON.stringify(r)).join("\n"));
const lines = (file: string) =>
  existsSync(join(FAKE_DOCKER, file)) ? readFileSync(join(FAKE_DOCKER, file), "utf8").trim().split("\n").filter(Boolean) : [];

test("a Docker name stands for a ticket by its id or the id's six characters", () => {
  assert.ok(idsIn("rd-k3m9px-qa-db-1").includes("rd-k3m9px"));
  assert.ok(idsIn("app:preview-7q2wzn").includes("rd-7q2wzn"));
  assert.deepEqual(idsIn("postgres:16-alpine"), ["rd-alpine"], "a word is only a candidate: the ticket must exist");
});

test("a released checkout takes its ticket's own containers and stacks with it, with their volumes; others stay", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 2 });
  const t = createTicket(w.db, "human:me", { title: "Tests against a database", repo: "clone" });
  const other = createTicket(w.db, "human:me", { title: "Another", repo: "clone" });
  claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  lease(w.pc, t.id, { deps: false });
  jsonl("ps.jsonl", [
    { ID: "c1", Names: `${t.id}-pg`, Labels: "" },
    { ID: "c2", Names: `${t.id}-qa-api-1`, Labels: `com.docker.compose.project=${t.id}-qa,com.docker.compose.service=api` },
    { ID: "c3", Names: `${other.id}-pg`, Labels: "" },
    { ID: "c4", Names: "my-own-browser", Labels: "" },
    { ID: "c5", Names: "radar-clone-s1-db-1", Labels: "com.docker.compose.project=radar-clone-s1" },
  ]);
  releaseSlot(w.pc, t.id);
  assert.deepEqual(lines("rm"), ["c1"], "its own container, removed with --volumes");
  assert.deepEqual(lines("down"), [`${t.id}-qa`], "its stack, down with its volumes");
});

test("the sweep removes what finished tickets left: their containers, images tagged for them, Radar's unused volumes", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 2 });
  const done = createTicket(w.db, "human:me", { title: "Finished", repo: "clone", status: "todo" });
  const running = createTicket(w.db, "human:me", { title: "Running", repo: "clone" });
  const waiting = createTicket(w.db, "human:me", { title: "Waiting for review", repo: "clone", status: "todo" });
  claim(w.db, "conductor", running.id, `worker-${running.id}`, w.cfg.leaseMs);
  lease(w.pc, running.id, { deps: false });
  setStatus(w.db, "human:me", done.id, "cancelled");
  const short = (id: string) => id.slice(3);
  jsonl("ps.jsonl", [
    { ID: "a", Names: `${done.id}-pg`, Labels: "" },
    { ID: "b", Names: `${running.id}-pg`, Labels: "" },
    { ID: "c", Names: `${waiting.id}-pg`, Labels: "" },
    { ID: "d", Names: "my-own-db", Labels: "" },
  ]);
  jsonl("images.jsonl", [
    { Repository: "app", Tag: `preview-${short(done.id)}` },
    { Repository: "app", Tag: `preview-${short(waiting.id)}` },
    { Repository: "app", Tag: "preview" },
    { Repository: "<none>", Tag: "<none>" },
  ]);
  jsonl("volumes.jsonl", [
    { Name: "radar-clone-s2_pgdata", Labels: "com.docker.compose.project=radar-clone-s2" },
    { Name: "radar-clone-s1_pgdata", Labels: "com.docker.compose.project=radar-clone-s1" },
    { Name: `${done.id}-qa_db`, Labels: `com.docker.compose.project=${done.id}-qa` },
    { Name: "shop_data", Labels: "com.docker.compose.project=shop" },
    { Name: "f00d", Labels: "" },
  ]);
  const swept = sweepLeftovers(w.db, log);
  assert.deepEqual(lines("rm"), ["a", "c"], "not the running ticket's, nor one that names no ticket");
  assert.deepEqual(lines("rmi"), [`app:preview-${short(done.id)}`], "only images of a closed ticket: one still open may come back");
  assert.deepEqual(
    lines("rmv"),
    ["radar-clone-s2_pgdata", `${done.id}-qa_db`],
    "a free checkout's, and a finished ticket's stack's; not the held checkout's, the person's project or an anonymous one",
  );
  assert.equal(swept.containers.length + swept.images.length + swept.volumes.length, 5);
});

test("a repo's env gives its agents variables from the checkout's own: its ports, and ports compose published", () => {
  assert.throws(() => validateSteps({ env: { PATH: "/x" } }), /not a repo's to set/);
  assert.throws(() => validateSteps({ env: { database_url: "x" } }), /upper case/);
  assert.throws(() => validateSteps({ env: { URL: "{port:postgres}" } }), /\{port:<service>:<port>\}/);
  const steps = validateSteps({
    env: {
      // biome-ignore lint/suspicious/noTemplateCurlyInString: ${VAR} is the env template syntax, shown as typed
      DATABASE_URL: "postgresql://postgres:postgres@localhost:${RADAR_PORT_BASE}/app",
      TEST_URL: "postgresql://localhost:{port:postgres:5432}/test",
      MISSING: "x:{port:redis:6379}",
    },
  });
  writeFileSync(join(FAKE_DOCKER, "port.postgres"), "0.0.0.0:55123\n");
  assert.deepEqual(resolveEnv(steps.env, w.dir, { PATH: process.env.PATH ?? "", RADAR_PORT_BASE: "20020" }, log), {
    DATABASE_URL: "postgresql://postgres:postgres@localhost:20020/app",
    TEST_URL: "postgresql://localhost:55123/test",
  });
});

test("only the person sets the variables a repo gives its agents: the lead and workers are refused", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: ${VAR} is the env template syntax, shown as typed
  const set = 'radar repo env my-app DATABASE_URL="postgresql://localhost:${RADAR_PORT_BASE}/app"';
  for (const role of ["lead", "coder"])
    assert.equal(
      decide({ tool: "bash", name: "Bash", input: { command: set }, cwd: "/tmp" }, loadRole(w.home, role), w.home).allow,
      false,
      `${role}: an agent's environment can change what every program it runs does`,
    );
});
