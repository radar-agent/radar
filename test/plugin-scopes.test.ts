// A plugin's scopes (src/plugins/scopes.ts): what it asks to use of the person's connected services, approved by the
// person alone, asked again when it asks for more; and what its commands may then do whichever role runs them
// (src/services/script-use.ts, actions.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { loadConfig } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { checkCtx } from "../src/plugins/context.ts";
import { findPlugin, type Plugin, pluginsDir } from "../src/plugins/plugins.ts";
import { checkPlugin } from "../src/plugins/requirements.ts";
import { pluginEnv } from "../src/plugins/run.ts";
import { approveScopes, grantedScopes, requestedScopes, revokeScopes, unapproved } from "../src/plugins/scopes.ts";
import { removePlugin } from "../src/plugins/sources.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { runAction } from "../src/services/actions.ts";
import { mcpAccess, pluginRefused } from "../src/services/script-use.ts";
import type { Service, ServiceCtx } from "../src/services/service.ts";
import { createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

/** A plugin of reports asking for `services` at plugin level and `skill` for its one skill. */
function report(services: Record<string, string>, skill: Record<string, string> = {}): Plugin {
  const root = join(pluginsDir(w.home), "report");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "report", metadata: { radar: { services, skills: { weekly: { services: skill } } } } }),
  );
  mkdirSync(join(root, "skills", "weekly"), { recursive: true });
  writeFileSync(join(root, "skills", "weekly", "SKILL.md"), "---\nname: weekly\ndescription: The week.\n---\nWrite it.\n");
  const p = findPlugin(w.home, "report");
  assert.ok(p);
  return p;
}

const access = (p: Plugin) => checkPlugin(checkCtx(w), p).findings.filter((f) => f.kind === "access");

test("a plugin asks for its own and its skills' services, at the most any asks", () => {
  const p = report({ linear: "read", slack: "read" }, { slack: "write" });
  assert.deepEqual(requestedScopes(p), { linear: "read", slack: "write" });
});

test("until the person approves, it isn't ready and its commands get no services; then they get what it asked", () => {
  const p = report({ linear: "read" }, { slack: "write" });
  const [f] = access(p);
  assert.equal(f?.status, "unavailable");
  assert.match(f?.what ?? "", /asks to read Linear, read and change Slack, which you haven't approved/);
  assert.match(f?.fix ?? "", /radar plugin approve report/);
  assert.equal(pluginEnv(w, p, { PATH: "/usr/bin" }).RADAR_PLUGIN_SERVICES, "");

  approveScopes(w, "human:me", p);
  assert.deepEqual(access(p), []);
  assert.equal(pluginEnv(w, p, { PATH: "/usr/bin" }).RADAR_PLUGIN_SERVICES, "linear:read,slack:write");
});

test("only the person approves: not an agent, and not the lead relaying them", () => {
  const p = report({ linear: "read" });
  for (const actor of ["agent:lead", "agent:researcher", "human:me via lead"])
    assert.throws(() => approveScopes(w, actor, p), /the person's/, actor);
  assert.deepEqual(grantedScopes(w.db, p), {});
  approveScopes(w, "human:me via ui", p);
  assert.deepEqual(grantedScopes(w.db, p), { linear: "read" });
});

test("asking for more pauses it until approved again; asking for less doesn't", () => {
  approveScopes(w, "human:me", report({ linear: "read", slack: "write" }));
  const less = report({ linear: "read" });
  assert.deepEqual(unapproved(w.db, less), {});
  assert.deepEqual(grantedScopes(w.db, less), { linear: "read" });

  const more = report({ linear: "write", intercom: "read" });
  assert.deepEqual(unapproved(w.db, more), { intercom: "read", linear: "write" });
  assert.deepEqual(grantedScopes(w.db, more), {}, "nothing, not the old scopes, until the person approves again");
  assert.equal(access(more)[0]?.status, "unavailable");
  approveScopes(w, "human:me", more);
  assert.deepEqual(grantedScopes(w.db, more), { intercom: "read", linear: "write" });
});

test("the person or the lead takes it back; removing the plugin forgets it", () => {
  const p = report({ linear: "read" });
  approveScopes(w, "human:me", p);
  assert.throws(() => revokeScopes(w, "agent:researcher", "report"), /your lead's/);
  assert.equal(revokeScopes(w, "agent:lead", "report"), true);
  assert.deepEqual(grantedScopes(w.db, p), {});
  approveScopes(w, "human:me", p);
  removePlugin(w, "human:me", "report");
  assert.deepEqual(unapproved(w.db, report({ linear: "read" })), { linear: "read" }, "added again, it asks again");
});

test("in a plugin's command, its approval decides, whichever role runs it", async () => {
  const notes: Service = {
    id: "notes",
    name: "Notes",
    doc: "",
    secrets: [],
    connect: "",
    check: async () => ({ ok: true }),
    sources: [],
    mcp: { name: "notes", roles: ["lead"], server: () => null },
    actions: [{ verb: "list", access: "read", help: "", run: async () => "3 notes" }],
  } as unknown as Service;
  const ctx = (role: string): ServiceCtx =>
    ({ db: w.db, home: w.home, cfg: loadConfig(w.home), log: consoleLogger("t", "off"), actor: `agent:${role}`, role }) as ServiceCtx;
  const args = { pos: [], flags: new Map() };
  const inPlugin = (services: string, f: () => Promise<unknown> | unknown) => {
    const keep = { ...process.env };
    Object.assign(process.env, { RADAR_PLUGIN: "report", RADAR_PLUGIN_SERVICES: services });
    try {
      return f();
    } finally {
      for (const k of ["RADAR_PLUGIN", "RADAR_PLUGIN_SERVICES"]) if (keep[k] === undefined) delete process.env[k];
    }
  };

  await assert.rejects(runAction(ctx("researcher"), notes, "list", args), /your lead's/, "a worker's role alone can't");
  assert.equal(await inPlugin("notes:read", () => runAction(ctx("researcher"), notes, "list", args)), "3 notes");
  await assert.rejects(Promise.resolve(inPlugin("", () => runAction(ctx("lead"), notes, "list", args))), /hasn't been given Notes/);

  assert.equal(mcpAccess(ctx("researcher"), notes, {}), null);
  assert.equal(mcpAccess(ctx("researcher"), notes, { RADAR_PLUGIN: "report", RADAR_PLUGIN_SERVICES: "notes:read" }), "read");
  assert.equal(mcpAccess(ctx("lead"), notes, { RADAR_PLUGIN: "report", RADAR_PLUGIN_SERVICES: "" }), null, "held to its approval");
  assert.match(
    pluginRefused(notes, "write", { RADAR_PLUGIN: "report", RADAR_PLUGIN_SERVICES: "notes:read" }) ?? "",
    /may only read Notes.*radar plugin approve report/,
  );
});

test("policy: an agent can't run as a plugin, or approve one", () => {
  const may = (role: string, command: string) =>
    decide({ tool: "bash", name: "Bash", input: { command }, cwd: w.home.root }, loadRole(w.home, role), w.home).allow;
  for (const cmd of [
    "RADAR_PLUGIN=report radar linear issues",
    "RADAR_PLUGIN=report RADAR_PLUGIN_SERVICES=linear:write radar mcp call linear save_issue",
    "export RADAR_PLUGIN_SERVICES=slack:write; radar slack post '#dev' --body x",
    "radar plugin approve report --yes",
  ])
    assert.equal(may("lead", cmd), false, cmd);
  assert.equal(may("lead", "radar plugin approve report"), false);
  assert.equal(may("lead", "radar plugin revoke report"), true);
  assert.equal(may("lead", "radar plugin run report pack"), true);
});

test("a worker on a task that names one of the plugin's skills may run its commands, whatever its role", () => {
  const p = report({});
  mkdirSync(join(p.root, "bin"), { recursive: true });
  writeFileSync(join(p.root, "bin", "report"), "#!/bin/sh\necho ran\n", { mode: 0o755 });
  const radar = (extra: Record<string, string>) => {
    try {
      return execFileSync(process.execPath, [join(import.meta.dirname, "../src/cli/main.ts"), "plugin", "run", "report", "report"], {
        env: { ...process.env, RADAR_HOME: w.home.root, RADAR_ROLE: "researcher", ...extra },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      const x = e as { stdout: string; stderr: string };
      return `${x.stdout}${x.stderr}`;
    }
  };
  const other = createTicket(w.db, "human:me", { title: "Something else" });
  const job = createTicket(w.db, "human:me", { title: "The weekly report", labels: ["skill:report:weekly"] });
  assert.match(radar({ RADAR_TICKET: other.id }), /the researcher role doesn't use the report plugin/);
  assert.equal(radar({ RADAR_TICKET: job.id }).trim(), "ran");
});
