// The first five minutes: what you need installed (checked, with the fix for each gap) and a demo project that gives
// you a real win before you point Radar at your own code.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../data/db.ts";
import * as tickets from "../data/tables/tickets.ts";
import { ADAPTERS, harnessLabel, harnessNames, installed } from "../harness/registry.ts";
import { herdrRunning } from "../herdr/client.ts";
import { type Config, patchConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { addRepo, type PoolCtx } from "../pool/pool.ts";
import { findRepo } from "../pool/repos.ts";
import { createTicket } from "../tasks/tickets.ts";

export type Check = { ok: boolean; what: string; fix?: string; optional?: boolean };

export const commandVersion = (cmd: string, args = ["--version"]) => {
  const r = run(cmd, args, { timeoutMs: 10_000 });
  return r.ok ? (r.stdout || r.stderr).trim().split("\n")[0] : null;
};

/** Everything Radar needs, each with how to fix it. */
export function prerequisites(cfg: Config): Check[] {
  const checks: Check[] = [];
  const [maj = 0] = process.versions.node.split(".").map(Number);
  checks.push(
    maj >= 26
      ? { ok: true, what: `Node ${process.versions.node}` }
      : {
          ok: false,
          what: `Node ${process.versions.node} is too old (need 26+, the current LTS)`,
          fix: "install Node 26 LTS or newer: https://nodejs.org (or nvm install 26)",
        },
  );
  const g = commandVersion("git");
  checks.push(g ? { ok: true, what: g } : { ok: false, what: "git not found", fix: "install git: https://git-scm.com" });
  const h = commandVersion("herdr");
  checks.push(
    h
      ? { ok: true, what: `${h}${herdrRunning() ? " (server running)" : " (not running yet: `radar` starts it)"}` }
      : { ok: false, what: "Herdr not found (the terminal workspace Radar's tabs live in)", fix: "install it: https://herdr.dev" },
  );
  const harnesses = ["pi", "claude", ...harnessNames().filter((n) => n !== "pi" && n !== "claude")].filter(installed);
  const chosen = cfg.harness === "auto" ? harnesses[0] : harnesses.includes(cfg.harness) ? cfg.harness : undefined;
  checks.push(
    chosen
      ? {
          ok: true,
          what: `agents run on ${harnessLabel(chosen)}${
            harnesses.length > 1
              ? `; also available: ${harnesses
                  .filter((x) => x !== chosen)
                  .map(harnessLabel)
                  .join(", ")}`
              : ""
          }`,
        }
      : {
          ok: false,
          what: cfg.harness === "auto" ? "no agent harness found" : `harness ${cfg.harness} isn't installed`,
          fix: `install one: ${ADAPTERS.map((x) => `${x.label} (${x.install})`).join("; ")}`,
        },
  );
  return checks;
}

/** `radar init --harness <name>`: which harness Radar's agents run on, chosen up front. Without it, `auto` picks the
 *  first installed (pi, then Claude Code, then the rest), which surprises someone who has two. A name Radar doesn't
 *  know is refused, with the names it does; one that isn't installed is allowed (init's check then says so). */
export function chooseHarness(h: Home, name: string): Config {
  if (name !== "auto" && !harnessNames().includes(name))
    throw new Error(`--harness is auto or one of ${harnessNames().join(", ")} (got ${name})`);
  return patchConfig(h, { harness: name }).config;
}

const DEMO_FILES: Record<string, string> = {
  "README.md": "# Radar demo\n\nA tiny project for Radar's first run: `sum` has a bug, and the test says so.\n",
  "sum.js": "// Adds two numbers.\nexport function sum(a, b) {\n  return a - b;\n}\n",
  "sum.test.js":
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { sum } from "../sum.js";\n\ntest("adds two numbers", () => {\n  assert.equal(sum(2, 3), 5);\n});\n',
  "package.json": '{\n  "name": "radar-demo",\n  "type": "module",\n  "scripts": { "test": "node --test" }\n}\n',
  ".gitignore": "node_modules/\n",
};

/** Makes the demo project (a git repo in your home), adds it as a repo with a pool of one, and files two tickets: fix
 * the bug, then (blocked on the fix) document it. Idempotent. Returns the ticket ids. */
export function setupDemo(c: { db: Db; home: Home; pc: PoolCtx }): { repo: string; fix: string; doc: string; created: boolean } {
  const dir = join(c.home.root, "demo");
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dir, { recursive: true });
    for (const [f, body] of Object.entries(DEMO_FILES)) writeFileSync(join(dir, f), body);
    const git = (...a: string[]) => run("git", a, { cwd: dir });
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("-c", "user.name=Radar", "-c", "user.email=radar@localhost", "commit", "-qm", "A tiny project with one bug");
  }
  const existing = tickets.list(c.db, { repo: "demo" }, { order: [["created_at", "asc"]] });
  if (existing.length >= 2) return { repo: "demo", fix: existing[0]?.id as string, doc: existing[1]?.id as string, created: false };
  if (!findRepo(c.db, "demo")) addRepo(c.pc, { path: dir, name: "demo", pool_size: 1, fetch: false });
  const fix = createTicket(c.db, c.pc.actor, {
    title: "Fix the failing test",
    repo: "demo",
    priority: 1,
    brief: "`npm test` fails: sum(2, 3) should be 5. Find the bug, fix it, make sure the test passes, and commit.",
    acceptance: ["npm test passes", "the fix is committed on the ticket's branch"],
  });
  const doc = createTicket(c.db, c.pc.actor, {
    title: "Document the fix in the README",
    repo: "demo",
    blockedBy: [fix.id],
    brief: "Add a short 'Changelog' section to README.md saying what was wrong with sum and how it was fixed. Commit it.",
  });
  return { repo: "demo", fix: fix.id, doc: doc.id, created: true };
}
