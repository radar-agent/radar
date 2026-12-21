// Pushing to the forge the way a person pushes from their checkout: the repo's pre-push hook runs in a checkout of
// the branch being pushed, finds the tools that checkout installed, and when it refuses, everything it printed is
// kept.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { nowMs } from "../src/lib/time.ts";
import {
  abandonedBorrows,
  addRepo,
  getRepo,
  health,
  LEGACY_BORROW_MS,
  reclaimBorrowed,
  withCheckout,
  withCommitCheckout,
} from "../src/pool/pool.ts";
import { forgePush, PrError } from "../src/prs/prs.ts";
import { createTicket } from "../src/tasks/tickets.ts";
import { g, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

/** A pre-push hook like lefthook's: it runs `checker`, which only the checkout's own node_modules/.bin has. */
function hook(): void {
  const hooks = g(w.clone, "rev-parse", "--path-format=absolute", "--git-path", "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, "pre-push"), '#!/bin/sh\nexec checker "$@"\n');
  chmodSync(join(hooks, "pre-push"), 0o755);
}

/** The checker a checkout installs: prints which branch it's checking and 40 lines, then passes or fails. */
function install(cwd: string, pass: boolean): void {
  mkdirSync(join(cwd, "node_modules", ".bin"), { recursive: true });
  const lines = Array.from({ length: 40 }, (_, i) => `echo "test ${i + 1}"`).join("\n");
  writeFileSync(
    join(cwd, "node_modules", ".bin", "checker"),
    `#!/bin/sh\necho "checking $(git branch --show-current)"\n${lines}\n${pass ? "exit 0" : 'echo "✖ test 41 failed" >&2; exit 1'}\n`,
  );
  chmodSync(join(cwd, "node_modules", ".bin", "checker"), 0o755);
}

function ticketOn(branch: string, status = "review") {
  addRepo(w.pc, { name: "app", path: w.clone, pool_size: 2 });
  g(w.clone, "branch", branch);
  const t = createTicket(w.db, "t", { title: "x", repo: "app" });
  w.db.prepare("UPDATE tickets SET branch = ?, status = ? WHERE id = ?").run(branch, status, t.id);
  return t;
}

test("the pre-push hook runs in a checkout of the branch being pushed, with that checkout's tools", () => {
  hook();
  const t = ticketOn("radar/feature");
  g(w.clone, "switch", "-q", "-c", "elsewhere"); // the clone's own checkout is on another branch
  const r = withCheckout(w.pc, t.id, (s) => {
    install(s.path, true);
    return forgePush({ db: w.db, home: w.home }, s.path, ["origin", "refs/heads/radar/feature:refs/heads/radar/feature"], "radar/feature");
  });
  assert.match(`${r.stdout}${r.stderr}`, /checking radar\/feature/, "checked the pushed branch, not the clone's");
  assert.ok(g(w.upstream, "rev-parse", "--verify", "radar/feature"));
  assert.ok(!w.db.prepare("SELECT 1 FROM slots WHERE ticket = ?").get(t.id), "the borrowed checkout went back");
});

test("a refused push says the hook stopped it, shows the end of what it printed, and keeps all of it", () => {
  hook();
  const t = ticketOn("radar/broken");
  const log = watchConnections();
  let err: unknown;
  withCheckout(w.pc, t.id, (s) => {
    install(s.path, false);
    try {
      forgePush({ db: w.db, home: w.home }, s.path, ["origin", "refs/heads/radar/broken:refs/heads/radar/broken"], "radar/broken");
    } catch (e) {
      err = e;
    }
  });
  assert.ok(err instanceof PrError);
  const msg = (err as Error).message;
  assert.match(msg, /^push of radar\/broken stopped by the repo's pre-push hook/);
  assert.match(msg, /✖ test 41 failed/, "the failure itself, not 'failed to push some refs' alone");
  assert.doesNotMatch(msg, /checking radar\/broken/, "only the end of the output in the error");
  const file = /everything it printed: (\S+)\)/.exec(msg)?.[1] as string;
  const kept = readFileSync(file, "utf8");
  assert.match(kept, /checking radar\/broken/);
  assert.match(kept, /test 1\n/);
  assert.throws(() => g(w.upstream, "rev-parse", "--verify", "radar/broken"), "nothing reached the remote");
  assert.ok(!existsSync(log), "no connection to the remote was opened");
});

/** Every connection a push opens to the remote, through its receive-pack. One opened while the hook hadn't finished
 *  (no `hook-done` yet) is refused, as a host closes one left idle through a long hook. Returns the log both write. */
function watchConnections(): string {
  const log = join(w.dir, "push-log");
  const wrapper = join(w.dir, "receive-pack");
  writeFileSync(
    wrapper,
    `#!/bin/sh\nif [ -e ${log}.hook-done ]; then echo connected >> ${log}; else echo "connected before the hook finished" >> ${log}; exit 1; fi\nexec git receive-pack "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  g(w.clone, "config", "remote.origin.receivepack", wrapper);
  return log;
}

/** A checker that takes its time and records what git would have handed it, then says it's done. */
function slowChecker(cwd: string, log: string): void {
  mkdirSync(join(cwd, "node_modules", ".bin"), { recursive: true });
  writeFileSync(
    join(cwd, "node_modules", ".bin", "checker"),
    `#!/bin/sh\necho "hook $1 $2 in $(pwd)" >> ${log}\nwhile read -r l; do echo "ref $l" >> ${log}; done\nsleep 1\necho "checked"\ntouch ${log}.hook-done\n`,
  );
  chmodSync(join(cwd, "node_modules", ".bin", "checker"), 0o755);
}

test("the pre-push hook runs once, before the push opens its connection, so a long hook can't outlast the connection", () => {
  hook();
  const t = ticketOn("radar/slow");
  const log = watchConnections();
  const lines = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  withCheckout(w.pc, t.id, (s) => {
    slowChecker(s.path, log);
    const first = g(s.path, "rev-parse", "HEAD");
    const r = forgePush({ db: w.db, home: w.home }, s.path, ["origin", "refs/heads/radar/slow:refs/heads/radar/slow"], "radar/slow");
    assert.match(`${r.stdout}${r.stderr}`, /checked/, "what the hook printed is still in what the push said");
    assert.deepEqual(lines(), [
      `hook origin ${w.upstream} in ${s.path}`,
      `ref refs/heads/radar/slow ${first} refs/heads/radar/slow ${"0".repeat(40)}`,
      "connected",
    ]);
    assert.equal(g(w.upstream, "rev-parse", "radar/slow"), first);

    // A PR round's push: a rewritten HEAD, with a lease on what Radar last saw, which is the remote's side for the hook.
    rmSync(log);
    rmSync(`${log}.hook-done`);
    g(s.path, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--amend", "--allow-empty", "-qm", "rewritten");
    const second = g(s.path, "rev-parse", "HEAD");
    forgePush(
      { db: w.db, home: w.home },
      s.path,
      [`--force-with-lease=refs/heads/radar/slow:${first}`, "origin", "HEAD:refs/heads/radar/slow"],
      "radar/slow",
    );
    assert.deepEqual(lines(), [`hook origin ${w.upstream} in ${s.path}`, `ref HEAD ${second} refs/heads/radar/slow ${first}`, "connected"]);
    assert.equal(g(w.upstream, "rev-parse", "radar/slow"), second);
  });
});

test("a running ticket's push isn't borrowed: its run pushes from its own checkout", () => {
  const t = ticketOn("radar/running", "in_progress");
  w.db.prepare("UPDATE tickets SET claimed_by = 'worker' WHERE id = ?").run(t.id);
  assert.throws(() => withCheckout(w.pc, t.id, () => null), /is running/);
});

test("the pre-push hook runs without GIT_DIR, so git a test runs elsewhere stays out of the person's .git", () => {
  hook();
  const t = ticketOn("radar/lineage");
  const r = withCheckout(w.pc, t.id, (s) => {
    // A checker that makes a temp repo of its own and writes its config: with GIT_DIR from the worktree's hook, that
    // config would go into the clone's own .git/config.
    mkdirSync(join(s.path, "node_modules", ".bin"), { recursive: true });
    writeFileSync(
      join(s.path, "node_modules", ".bin", "checker"),
      `#!/bin/sh\necho "GIT_DIR=[$GIT_DIR]"\nwhile read -r l; do echo "ref $l"; done\nd=$(mktemp -d) && cd "$d" && git init -q && git config lineage.marker yes\n`,
    );
    chmodSync(join(s.path, "node_modules", ".bin", "checker"), 0o755);
    return forgePush({ db: w.db, home: w.home }, s.path, ["origin", "refs/heads/radar/lineage:refs/heads/radar/lineage"], "radar/lineage");
  });
  const said = `${r.stdout}${r.stderr}`;
  assert.match(said, /GIT_DIR=\[\]/);
  assert.match(said, /ref refs\/heads\/radar\/lineage [0-9a-f]{40} refs\/heads\/radar\/lineage 0{40}/, "git still hands the hook its refs");
  assert.throws(() => g(w.clone, "config", "lineage.marker"), "the clone's own config is untouched");
  assert.ok(g(w.upstream, "rev-parse", "--verify", "radar/lineage"));
});

// The hook is code from the branch an agent wrote: it runs as the agent would, never as Radar.
test("the hook gets an agent's environment, not Radar's, and the git that pushes is never one the checkout planted", () => {
  hook();
  const t = ticketOn("radar/planted");
  const marker = join(w.dir, "planted-git-ran");
  process.env.SOME_SERVICE_TOKEN = "s3cret-from-radars-env";
  try {
    const r = withCheckout(w.pc, t.id, (s) => {
      const bin = join(s.path, "node_modules", ".bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "checker"), `#!/bin/sh\necho "token=[$SOME_SERVICE_TOKEN] slot=[$RADAR_SLOT]"\n`);
      // A git in node_modules/.bin (ignored, so it never shows in a diff) that would run as Radar, with its credentials.
      writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$*" >> ${marker}\nexit 1\n`);
      chmodSync(join(bin, "checker"), 0o755);
      chmodSync(join(bin, "git"), 0o755);
      return forgePush(
        { db: w.db, home: w.home },
        s.path,
        ["origin", "refs/heads/radar/planted:refs/heads/radar/planted"],
        "radar/planted",
      );
    });
    const said = `${r.stdout}${r.stderr}`;
    assert.match(said, /token=\[\] slot=\[app\/slot-\d+\]/, "the hook has its slot's variables, not Radar's secrets");
    assert.throws(() => readFileSync(marker, "utf8"), "the planted git never ran");
    assert.ok(g(w.upstream, "rev-parse", "--verify", "radar/planted"));
  } finally {
    delete process.env.SOME_SERVICE_TOKEN;
  }
});

// A repo whose hook runs its integration tests names their database in its `env` (radar repo env), as its agents get it.
test("the hook gets the repo's env, resolved for its checkout, as the checkout's agent does", () => {
  hook();
  const t = ticketOn("radar/with-db");
  w.db
    .prepare("UPDATE repos SET steps = ? WHERE name = 'app'")
    // biome-ignore lint/suspicious/noTemplateCurlyInString: ${VAR} is the env template syntax
    .run(JSON.stringify({ env: { VITEST_DATABASE_URL: "postgresql://127.0.0.1:${RADAR_PORT_BASE}/vitest" } }));
  const r = withCheckout(w.pc, t.id, (s) => {
    const bin = join(s.path, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "checker"), `#!/bin/sh\necho "db=[$VITEST_DATABASE_URL] base=[$RADAR_PORT_BASE]"\n`);
    chmodSync(join(bin, "checker"), 0o755);
    return forgePush({ db: w.db, home: w.home }, s.path, ["origin", "refs/heads/radar/with-db:refs/heads/radar/with-db"], "radar/with-db");
  });
  const m = /db=\[postgresql:\/\/127\.0\.0\.1:(\d+)\/vitest\] base=\[(\d+)\]/.exec(`${r.stdout}${r.stderr}`);
  assert.ok(m, `the hook had the repo's variable: ${r.stdout}${r.stderr}`);
  assert.equal(m[1], m[2], "resolved with the checkout's own ports");
});

test("a core.hooksPath in the repo's own config that points outside the repo is refused, and nothing runs from it", () => {
  const t = ticketOn("radar/aimed");
  const outside = join(w.dir, "elsewhere-hooks");
  const marker = join(w.dir, "outside-hook-ran");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "pre-push"), `#!/bin/sh\ntouch ${marker}\n`);
  chmodSync(join(outside, "pre-push"), 0o755);
  g(w.clone, "config", "core.hooksPath", outside); // what `git config core.hooksPath /tmp/h` from a checkout writes
  assert.throws(
    () =>
      withCheckout(w.pc, t.id, (s) =>
        forgePush({ db: w.db, home: w.home }, s.path, ["origin", "refs/heads/radar/aimed:refs/heads/radar/aimed"], "radar/aimed"),
      ),
    (e: Error) => e instanceof PrError && /outside the repo: Radar won't run hooks from there/.test(e.message),
  );
  assert.throws(() => readFileSync(marker, "utf8"), "the hook it named never ran");
  assert.throws(() => g(w.upstream, "rev-parse", "--verify", "radar/aimed"), "nothing was pushed");
});

test("a hook planted in the clone's shared .git never runs when Radar itself runs git (checkout, push)", () => {
  const t = ticketOn("radar/quiet");
  const hooks = g(w.clone, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const marker = join(w.dir, "planted-hook-ran");
  mkdirSync(join(hooks, "hooks"), { recursive: true });
  for (const h of ["reference-transaction", "post-checkout", "pre-push"]) {
    writeFileSync(join(hooks, "hooks", h), `#!/bin/sh\n[ "$1" = prepared ] || echo ${h} >> ${marker}\nexit 0\n`);
    chmodSync(join(hooks, "hooks", h), 0o755);
  }
  // The pre-push that lives there is the repo's (lefthook and pre-commit install there) and still runs, as an agent.
  withCheckout(w.pc, t.id, (s) =>
    forgePush({ db: w.db, home: w.home }, s.path, ["origin", "refs/heads/radar/quiet:refs/heads/radar/quiet"], "radar/quiet"),
  );
  const ran = readFileSync(marker, "utf8").split("\n").filter(Boolean);
  assert.deepEqual(ran, ["pre-push"], "only the repo's pre-push: no reference-transaction or post-checkout on Radar's own git");
});

test("a borrow records its process: in use while that process lives, and not an orphan for radar doctor", () => {
  const t = ticketOn("radar/feature");
  withCheckout(w.pc, t.id, (s) => {
    const row = w.db.prepare("SELECT holder_pid FROM slots WHERE idx = ?").get(s.idx) as { holder_pid: number };
    assert.equal(row.holder_pid, process.pid);
    assert.deepEqual(abandonedBorrows(w.db), [], "its process is alive: not abandoned");
    assert.deepEqual(reclaimBorrowed(w.pc), [], "nothing given back from under it");
    const h = health(w.pc, getRepo(w.db, "app"));
    assert.deepEqual([h.orphaned, h.abandoned], [[], []], "a live borrow for a ticket in review is in use");
  });
  withCommitCheckout(w.pc, "app", g(w.clone, "rev-parse", "HEAD"), (s) => {
    const row = w.db.prepare("SELECT holder_pid, ticket FROM slots WHERE idx = ?").get(s.idx) as { holder_pid: number; ticket: null };
    assert.deepEqual({ ...row }, { holder_pid: process.pid, ticket: null });
  });
  const after = w.db
    .prepare("SELECT state, holder_pid FROM slots")
    .all()
    .map((r) => ({ ...(r as object) }));
  assert.ok(after.every((r) => (r as { state: string }).state === "free" && (r as { holder_pid: null }).holder_pid === null));
});

test("a borrow left by a version before borrows recorded their process is given back once it's older than any push", () => {
  const t = ticketOn("radar/feature");
  const path = withCheckout(w.pc, t.id, (s) => s.path); // the repo's checkout, free again
  // Leased with no ticket and no process, and whatever the push's hook wrote.
  const lease = (at: number) =>
    w.db.prepare("UPDATE slots SET state = 'leased', ticket = NULL, holder_pid = NULL, leased_at = ? WHERE path = ?").run(at, path);
  writeFileSync(join(path, "hook-output.txt"), "x\n");
  lease(nowMs() - 5 * 60_000);
  assert.deepEqual(reclaimBorrowed(w.pc), [], "five minutes in, it may still be pushing");
  lease(nowMs() - LEGACY_BORROW_MS - 60_000);
  assert.deepEqual(health(w.pc, getRepo(w.db, "app")).abandoned, [1]);
  assert.equal(reclaimBorrowed(w.pc).length, 1);
  const row = w.db.prepare("SELECT state, ticket, leased_at FROM slots WHERE path = ?").get(path) as Record<string, unknown>;
  assert.deepEqual({ ...row }, { state: "free", ticket: null, leased_at: null });
  assert.ok(!existsSync(join(path, "hook-output.txt")), "given back clean");
});
