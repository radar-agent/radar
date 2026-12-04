// Attended sessions: a role you talk with in your terminal (the lead, `radar meet`'s interviewer), started the way
// every other agent is started (its configuration, connection, effort, hooks and credentials), in your home.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "../context/compile.ts";
import type { Db } from "../data/db.ts";
import { githubReadEnv } from "../forge/github/read-token.ts";
import { budgetHold, effortFor, layerOff } from "../harness/catalog.ts";
import type { Harness } from "../harness/harness.ts";
import { agentsFailing } from "../harness/holds.ts";
import { connectionEnv, harnessByName, pickHarness } from "../harness/index.ts";
import { hookEnv } from "../harness/kit.ts";
import { adapter, installed, modelInfo } from "../harness/registry.ts";
import { type EffortLevel, harnessModel, pickRoute, type Route, routesFor, routeText } from "../harness/routes.ts";
import { agentEnv } from "../lib/agent-env.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { pathWithRadar } from "../lib/self.ts";
import { nowMs } from "../lib/time.ts";
import { loadRole } from "../roles/roles.ts";
import { allServices } from "../services/index.ts";
import { mcpServers } from "../services/service.ts";
import { contextRows } from "../usage/ledger.ts";
import { sessionFile } from "./fallback.ts";

export type AttendedCtx = { home: Home; cfg: Config; db: Db; log: Logger; actor: string };

/** Why an attended session can't start, in words the person can act on (the CLI shows it as a usage error). */
export class AttendedError extends Error {
  override name = "AttendedError";
}

/** The configuration an attended role (the lead, the interviewer) starts on: its first route whose harness is installed,
 *  that's switched on and whose connection isn't held (src/harness/routes.ts), with its effort moved to a level the
 *  model has and you've left on (effortFor, as every other start does). `avoid`: a connection to pass over as if held
 *  (the lead's, when its session stopped answering: that holds no one else). */
export type Attended = { h: Harness; model?: string | null; label: string; route: Route | null; effort?: EffortLevel | null };
export function attendedRoute(c: AttendedCtx, role: string, o: { avoid?: string } = {}): Attended {
  let tier: "frontier" | "small" = "frontier";
  try {
    tier = loadRole(c.home, role).tier;
  } catch {}
  const r = routesFor(c.cfg, role, tier, installed);
  if (r.from.startsWith("harness ")) {
    const h = pickHarness(c.cfg);
    return { h, label: h.name, route: null };
  }
  const blocked = (x: Route) => layerOff(c.cfg, x, { custom: modelInfo(x).custom, supported: modelInfo(x).efforts });
  const p = pickRoute(r.routes, {
    available: installed,
    held: (a) => (a === o.avoid || agentsFailing(c.db, nowMs(), a) || budgetHold(c.db, c.cfg, a) ? "held" : null),
    blocked,
  });
  // Every connection held: the first that's installed and switched on still starts (you're here to talk); one that's
  // switched off never does.
  const route = p.route ?? r.routes.find((x) => installed(x.harness) && !blocked(x));
  if (!route) {
    if (!r.routes.some((x) => installed(x.harness)))
      throw new AttendedError(
        `none of ${role}'s configurations has its harness installed (${r.routes.map(routeText).join(", ")}): radar models`,
      );
    throw new AttendedError(
      `none of ${role}'s configurations is switched on (${p.skipped.map((s) => `${s.route}: ${s.why}`).join("; ")}): radar models`,
    );
  }
  return {
    h: harnessByName(c.cfg, route.harness),
    model: harnessModel(route),
    label: routeText(route),
    route,
    effort: effortFor(c.cfg, route, null, modelInfo(route).efforts),
  };
}

/** What an attended session starts, built the way every other start builds it: the route's model, connection and
 *  effort; the connection's credentials (connectionEnv: a key from the vault for one on an API key, a key your shell
 *  exports withheld on a subscription); Radar's hook environment; the read-only GitHub token. Writes the session's
 *  scratch files and spawns nothing, so a test can read it. `from`: the environment to start from (yours). */
export function attendedCommand(
  c: AttendedCtx,
  role: string,
  picked: Attended,
  o: { task: string; session?: { id: string; resume: boolean }; from?: NodeJS.ProcessEnv },
): { argv: string[]; env: Record<string, string>; tokens: number; sections: ReturnType<typeof contextRows> } {
  const cc = compile(c, { role, task: o.task });
  const argv = picked.h.interactiveCommand({
    role,
    system: cc.system,
    prompt: cc.prompt,
    cwd: c.home.root,
    tools: cc.role.tools,
    tier: cc.role.tier,
    ...(picked.model !== undefined ? { model: picked.model } : {}),
    ...(picked.effort ? { effort: picked.effort } : {}),
    ...(picked.route ? { connection: picked.route.connection } : {}),
    scratchDir: mkdtempSync(join(tmpdir(), `radar-${role}-`)),
    ...(o.session ? { session: o.session } : {}),
    mcp: mcpServers(c.db, allServices(c.cfg), role),
  });
  const env = agentEnv(
    adapter(picked.h.name).env,
    {
      ...hookEnv(role, null),
      PATH: pathWithRadar(c.home.root),
      ...(picked.route ? connectionEnv(c, picked.route) : {}),
      ...githubReadEnv(c),
    },
    { pass: c.cfg.agentEnvPass, ...(o.from ? { from: o.from } : {}) },
  );
  return { argv, env, tokens: cc.tokens, sections: contextRows(cc) };
}

/** An interactive session in `role`, in your home, with Radar's hooks (rulings get confirmed; every tool call goes
 * through the policy engine). Returns when you leave it. */
export function runInteractive(c: AttendedCtx, role: string, task: string, o: { session?: { id: string; resume: boolean } } = {}): number {
  const picked = attendedRoute(c, role);
  const { argv, env, tokens } = attendedCommand(c, role, picked, { task, ...(o.session ? { session: o.session } : {}) });
  c.log.info(
    `${role}.start`,
    `${role} session on ${picked.label} (${tokens} tokens of starting context)${o.session ? `, ${o.session.resume ? "resuming" : "new"} conversation ${o.session.id}` : ""}`,
  );
  return spawnSync(argv[0] as string, argv.slice(1), { cwd: c.home.root, stdio: "inherit", env }).status ?? 0;
}

/** Whether a harness can pick an attended conversation back up, by its adapter: it says it can, and says where it
 *  writes a conversation (sessionLog: Radar resumes one only while that file is there). */
export function resumable(harness: string): boolean {
  const a = adapter(harness);
  return a.supports.resume && Boolean(a.sessionLog);
}

/** A conversation's file, by its harness's adapter, when it's still there. */
export function transcriptOf(c: { home: Home }, harness: string, id: string): string | null {
  const f = sessionFile(harness, c.home.root, id);
  return f && existsSync(f) ? f : null;
}
