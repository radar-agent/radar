// Picking a harness, and running a role through it with the usage recorded. Everything else in Radar calls these.

import { type CompileOpts, compile } from "../context/compile.ts";
import { type Db, event } from "../data/db.ts";
import { insert as insertUsage } from "../data/tables/usage.ts";
import type { Config, HarnessName, Tier } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { redact } from "../lib/redact.ts";
import { pathWithRadar } from "../lib/self.ts";
import { nowMs } from "../lib/time.ts";
import { contextRows, recordContext, recordLedger, recordRunSummary, type Tags, usageTags } from "../usage/ledger.ts";
import { budgetHold, effortFor, layerOff } from "./catalog.ts";
import { isAgentDown } from "./down.ts";
import { type Harness, NO_USAGE, type RunResult, type Tool } from "./harness.ts";
import { agentsFailing } from "./holds.ts";
import { ADAPTERS, adapter, adapterOf, installed, makeHarness, modelInfo } from "./registry.ts";
import { accountOf, type EffortLevel, harnessModel, type Route, routesFor, routeText } from "./routes.ts";

export class HarnessError extends Error {
  override name = "HarnessError";
}

/** A harness by name (src/harness/registry.ts). */
export function harnessByName(cfg: Config, name: HarnessName): Harness {
  if (!adapterOf(name)) throw new HarnessError(`no harness ${name} (Radar knows ${ADAPTERS.map((a) => a.name).join(", ")})`);
  return makeHarness(cfg, name);
}

/** The configured harness; `auto` prefers pi (any model) when it's installed, else Claude Code, else any installed. */
export function pickHarness(cfg: Config, override?: HarnessName): Harness {
  const want = override ?? cfg.harness;
  if (want !== "auto") {
    const h = harnessByName(cfg, want);
    if (!h.available()) throw new HarnessError(`harness ${want} isn't installed (${adapter(want).install})`);
    return h;
  }
  const order = ["pi", "claude", ...ADAPTERS.map((a) => a.name).filter((n) => n !== "pi" && n !== "claude")];
  const name = order.find(installed);
  if (name) return makeHarness(cfg, name);
  throw new HarnessError(`no agent harness found: install one of ${ADAPTERS.map((a) => `${a.label} (${a.install})`).join("; ")}`);
}

export type AgentCtx = { db: Db; home: Home; cfg: Config; log: Logger; harness?: Harness };

/** Records what a run cost (the `usage` row holds and spending caps read), and, when nothing else put the run in the
 *  usage ledger (a harness with no per-request report, or one whose report couldn't be read), its summary row there:
 *  every run reaches the ledger (src/usage/ledger.ts recordRunSummary). Record the run's own requests first.
 *  `epoch`/`tags`: the run's claim and tags, when the caller has them (else they're worked out from the row). */
export function recordUsage(
  db: Db,
  h: string,
  role: string,
  ticket: string | null,
  r: Pick<RunResult, "usage" | "model" | "ms" | "session">,
  contextTokens: number,
  route?: Route | null,
  effort?: string | null,
  o: { epoch?: number | null; tags?: Tags } = {},
): void {
  const row = {
    at: nowMs(),
    harness: h,
    role,
    ticket,
    model: r.model,
    input: r.usage.input,
    output: r.usage.output,
    cache_read: r.usage.cacheRead,
    cache_write: r.usage.cacheWrite,
    cost_usd: r.usage.costUsd,
    context_tokens: contextTokens,
    ms: r.ms,
    config: route ? routeText({ ...route, effort: null }) : null,
    connection: route ? accountOf(route) : null,
    effort: effort ?? null,
    session: r.session ?? null,
  };
  const id = Number(insertUsage(db, row).lastInsertRowid);
  try {
    recordRunSummary(db, { id, ...row }, o);
  } catch {} // the conductor's catch-up adds it (catchUpSummaries)
}

/** What a connection needs in the agent's environment, by its harness's adapter: a key from Radar's vault for a
 *  connection on an API key; on a subscription, any key your shell exports withheld so it can't be used instead. */
export function connectionEnv(c: { db: Db; home: Home }, r: Route): Record<string, string> {
  const a = adapterOf(r.harness);
  if (!a) return {};
  try {
    return a.connectionEnv(c, r);
  } catch (e) {
    throw new HarnessError((e as Error).message);
  }
}

/** Why a configuration may not start an agent now, as for any start: a layer switched off (your switches, the privacy
 *  switch: layerOff), or its connection held (a usage limit, a lost login, a spending cap). Null when it may. */
export function routeBlocked(c: Pick<AgentCtx, "db" | "cfg">, r: Route): string | null {
  const info = modelInfo(r);
  const off = layerOff(c.cfg, r, { custom: info.custom, supported: info.efforts });
  if (off) return off;
  const account = accountOf(r);
  const held = agentsFailing(c.db, nowMs(), account) ?? budgetHold(c.db, c.cfg, account);
  return held ? `${account} is held (${held.why})` : null;
}

/** Compiles a role's context and runs it headless once: the path every one-shot (reviewer, sleep pass, voice
 * analysis, writer, the gate's second reviewer) takes, so each records its usage, its starting context, its requests,
 * and a stop because the agent is down, the same way. Returns the result; failures are reported, not thrown, so callers
 * decide.
 *  - route: run on this configuration rather than the role's routes (the gate's Codex: the one its sign-in fixes); it
 *    still starts only when routeBlocked says it may, else the result fails with why, nothing run.
 *  - tools: fewer tools than the role's (a reviewer that only reads).
 *  - connectionEnv: the connection's environment, when its key comes from somewhere else than connectionEnv reads it. */
export function runRole(
  c: AgentCtx,
  o: CompileOpts & {
    input: string;
    cwd?: string;
    timeoutMs?: number;
    tier?: Tier;
    effort?: string | null;
    route?: Route;
    tools?: Tool[];
    connectionEnv?: Record<string, string>;
  },
): RunResult & { contextTokens: number; ranOn: string } {
  const ctx = compile(c, o);
  const prompt = [ctx.prompt, o.input].filter(Boolean).join("\n\n");
  const tier = o.tier ?? ctx.role.tier;
  if (o.route && !c.harness) {
    const why = installed(o.route.harness) ? routeBlocked(c, o.route) : `${adapter(o.route.harness).label} isn't installed`;
    if (why)
      return {
        ok: false,
        text: "",
        usage: { ...NO_USAGE },
        model: null,
        ms: 0,
        error: `not run: ${why}`,
        contextTokens: ctx.tokens,
        ranOn: routeText(o.route),
      };
  }
  // A harness given by the caller (tests) runs as is. Otherwise the role's routes in order: a route whose account is
  // held, or whose run says the agent is down (a usage limit, a lost login), falls through to the next. A ticket's
  // own configuration is its worker's, never a reviewer's or a verifier's: a ticket pinned to a local model on a
  // worker machine once sent its code reviewer looking for that model on the hub, and its review never ran.
  const tries: { h: Harness; model?: string | null; label: string; route?: Route; effort?: EffortLevel | null }[] = c.harness
    ? [{ h: c.harness, label: c.harness.name }]
    : o.route
      ? // A configuration without a model runs on the `models` setting for its tier, else the harness's default.
        [
          {
            h: harnessByName(c.cfg, o.route.harness),
            model: o.route.model ? harnessModel(o.route) : undefined,
            label: routeText(o.route),
            route: o.route,
            effort: effortFor(c.cfg, o.route, (o.effort ?? null) as EffortLevel | null, modelInfo(o.route).efforts),
          },
        ]
      : (() => {
          const r = routesFor(c.cfg, ctx.role.name, tier, installed);
          const legacy = r.from.startsWith("harness ");
          const usable = r.routes.filter((x) => legacy || installed(x.harness));
          // Switched-off layers never run; held or capped connections are skipped while another can take it.
          const on = usable.filter((x) => !layerOff(c.cfg, x, { custom: modelInfo(x).custom, supported: modelInfo(x).efforts }));
          const free = on.filter((x) => !agentsFailing(c.db, nowMs(), accountOf(x)) && !budgetHold(c.db, c.cfg, accountOf(x)));
          return (free.length ? free : on.slice(0, 1)).map((x) => ({
            h: harnessByName(c.cfg, x.harness),
            model: legacy ? undefined : harnessModel(x),
            label: routeText(x),
            route: x,
            effort: effortFor(c.cfg, x, (o.effort ?? null) as EffortLevel | null, modelInfo(x).efforts),
          }));
        })();
  if (!tries.length) throw new HarnessError(`no route for ${ctx.role.name} has its harness installed (radar models)`);
  let last: RunResult | null = null;
  let ranOn = tries[0]?.label ?? "";
  for (const [i, t] of tries.entries()) {
    ranOn = t.label;
    const log = c.log.with({ role: ctx.role.name, harness: t.h.name, ...(o.ticket ? { task: o.ticket.id } : {}) });
    log.info("agent.run", `running ${ctx.role.name} on ${t.label} (${ctx.tokens} tokens of context)`);
    const r = t.h.runHeadless({
      role: ctx.role.name,
      system: ctx.system,
      prompt,
      cwd: o.cwd ?? c.home.root,
      tools: o.tools ?? ctx.role.tools,
      tier,
      ...(t.model !== undefined ? { model: t.model } : {}),
      ...(t.route ? { connection: t.route.connection } : {}),
      ...(t.effort ? { effort: t.effort } : {}),
      ticket: o.ticket?.id ?? null,
      timeoutMs: o.timeoutMs,
      env: {
        RADAR_HOME: c.home.root,
        PATH: pathWithRadar(c.home.root),
        ...(t.route ? (o.connectionEnv ?? connectionEnv(c, t.route)) : {}),
      },
    });
    // The usage ledger: its starting context by section, then its requests and tool calls from the transcript, then
    // what it cost (with a summary row in the ledger when there was no transcript to read).
    const id = o.ticket?.id ?? null;
    const epoch = o.ticket ? o.ticket.claim_epoch : null;
    let tags: Tags | undefined;
    try {
      tags = usageTags(c.db, id, epoch, {
        role: ctx.role.name,
        route: t.route ? { ...t.route, effort: t.effort ?? null } : null,
        harness: t.h.name,
      });
      recordContext(c.db, id, epoch, contextRows(ctx), tags, undefined, id ? null : (r.session ?? null));
      const l = r.session && t.h.ledger ? t.h.ledger(o.cwd ?? c.home.root, r.session) : null;
      if (l) recordLedger(c.db, id, epoch, { ...l, harness: l.harness ?? t.h.name }, tags);
    } catch (e) {
      log.warn("usage.ledger", `couldn't record ${ctx.role.name}'s requests: ${(e as Error).message}`);
    }
    try {
      recordUsage(c.db, t.h.name, ctx.role.name, id, r, ctx.tokens, t.route ?? null, t.effort ?? null, {
        epoch,
        ...(tags ? { tags } : {}),
      });
    } catch (err) {
      c.log.warn("usage.not_recorded", `${ctx.role.name}: ${(err as Error).message}`);
    }
    if (r.ok) {
      log.info("agent.done", `${ctx.role.name} done`, {
        ms: r.ms,
        in: r.usage.input,
        out: r.usage.output,
        usd: Number(r.usage.costUsd.toFixed(4)),
      });
      return { ...r, contextTokens: ctx.tokens, ranOn };
    }
    log.error(
      "agent.failed",
      `${ctx.role.name} failed on ${t.label}: ${r.error ?? "unknown"}${isAgentDown(r.error) && i + 1 < tries.length ? `; trying ${tries[i + 1]?.label}` : ""}`,
      { ms: r.ms },
    );
    // The agent itself is down (a usage limit, a lost login): its connection is held for everyone, as when a worker
    // stops so, with the agent stop holds are read from (agentsFailing). A one-shot isn't a run of the ticket (nothing
    // was claimed), so the stop names no ticket and costs none an attempt; the ticket it was for rides in the payload.
    if (t.route && isAgentDown(r.error)) {
      try {
        event(c.db, `agent:${ctx.role.name}`, "agent_exit", null, {
          code: 1,
          ms: r.ms,
          usd: r.usage.costUsd,
          quick: false,
          why: redact(r.error ?? ""),
          account: accountOf(t.route),
          route: routeText(t.route),
          role: ctx.role.name,
          ...(o.ticket ? { for: o.ticket.id } : {}),
        });
      } catch (e) {
        log.warn("agent.exit_not_recorded", `${ctx.role.name}: ${(e as Error).message}`);
      }
    }
    last = r;
    if (!isAgentDown(r.error)) break;
  }
  return { ...(last as RunResult), contextTokens: ctx.tokens, ranOn };
}

/** Pulls the first JSON object out of a model's reply (models sometimes wrap it in prose or a code fence). */
export function parseJsonReply<T>(text: string): T {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  const body = fenced ?? text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end < start) throw new HarnessError(`expected JSON, got: ${text.slice(0, 200)}`);
  return JSON.parse(body.slice(start, end + 1)) as T;
}
