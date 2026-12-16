// Picking a harness, and running a role through it with the usage recorded.

import type { Static, TSchema } from "typebox";
import { type CompileOpts, compile } from "../context/compile.ts";
import { type Db, event } from "../data/db.ts";
import { insert as insertUsage } from "../data/tables/usage.ts";
import type { Config, HarnessName, Tier } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { redact } from "../lib/redact.ts";
import { pathWithRadar } from "../lib/self.ts";
import { nowMs } from "../lib/time.ts";
import { loadRole } from "../roles/roles.ts";
import { contextRows, recordContext, recordLedger, recordRunSummary, type Tags, usageTags } from "../usage/ledger.ts";
import { budgetHold, effortFor, layerOff, trainsFor } from "./catalog.ts";
import { isAgentDown } from "./down.ts";
import { type Harness, NO_USAGE, type RunResult, type Tool } from "./harness.ts";
import { routeHold, scopeText } from "./holds.ts";
import { ADAPTERS, adapter, adapterOf, dataUse, installed, makeHarness, modelInfo } from "./registry.ts";
import { jsonSchema, readReply, replyAsk } from "./reply.ts";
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

/** Records what a run cost (the `usage` row holds and spending caps read), plus a summary row in the usage ledger when
 *  nothing else put the run there. Record the run's own requests first. `epoch`/`tags`: the run's claim and tags, when
 *  the caller has them (else they're worked out from the row). */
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
 *  connection on an API key; on a subscription, any key the shell exports withheld so it can't be used instead. */
export function connectionEnv(c: { db: Db; home: Home }, r: Route): Record<string, string> {
  const a = adapterOf(r.harness);
  if (!a) return {};
  try {
    return a.connectionEnv(c, r);
  } catch (e) {
    throw new HarnessError((e as Error).message);
  }
}

/** Why a configuration can't start an agent now though it's switched on: its connection held (a usage limit, a lost
 *  login, a spending cap), or its model held there for its own limit. Null when it can. */
export function heldWhy(c: Pick<AgentCtx, "db" | "cfg">, r: Route): string | null {
  const held = routeHold(c.db, nowMs(), r);
  if (held) return `${scopeText(held)} is held (${held.why})`;
  const cap = budgetHold(c.db, c.cfg, accountOf(r));
  return cap ? `${accountOf(r)} is held (${cap.why})` : null;
}

/** Why a configuration may not start an agent now: a layer switched off (layerOff), or it's held (heldWhy). Null when
 *  it may. */
export function routeBlocked(c: Pick<AgentCtx, "db" | "cfg">, r: Route): string | null {
  const info = modelInfo(r);
  return layerOff(c.cfg, r, { custom: info.custom, supported: info.efforts }) ?? heldWhy(c, r);
}

/** Whether a configuration's provider is known not to train on what it's sent (the person's check counts). */
export const keepsPrivate = (cfg: Config, r: Route): boolean => trainsFor(cfg, r, dataUse(r)).trains === "no";

/** Why `role` can't read text that must stay out of training (a customer's words) now: none of its switched-on
 *  configurations is known not to train. Null when one is. */
export function privateBlocked(c: Pick<AgentCtx, "cfg" | "home">, role: string): string | null {
  const r = routesFor(c.cfg, role, loadRole(c.home, role).tier, installed);
  const on = r.routes.filter((x) => !layerOff(c.cfg, x, { custom: modelInfo(x).custom, supported: modelInfo(x).efforts }));
  if (on.some((x) => keepsPrivate(c.cfg, x))) return null;
  return `none of the ${role}'s configurations is known not to train on what it's sent: put one that doesn't first in its routes (radar models), or mark a connection you've checked (radar models checked <connection>)`;
}

/** Compiles a role's context and runs it headless once: the path every one-shot agent takes, so each records its
 * usage, its starting context, its requests, and a stop because the agent is down, the same way. Failures are
 * returned, not thrown.
 *  - route: run on this configuration rather than the role's routes; it still starts only when routeBlocked allows,
 *    else the result fails with why.
 *  - tools: fewer tools than the role's (a reviewer that only reads).
 *  - connectionEnv: the connection's environment, when its key comes from somewhere connectionEnv doesn't read.
 *  - private: the input is someone's data that must stay out of training: only configurations known not to train
 *    on what they're sent run it (keepsPrivate), else the result fails with why. */
export type RoleOpts = CompileOpts & {
  input: string;
  /** The stage it runs (src/tasks/stages.ts), for the usage ledger's kind: the gate's reviewer, a module's pass. */
  stage?: string;
  /** The workflow (name@version) that chose its role, if one did, for the usage ledger. */
  workflow?: string | null;
  cwd?: string;
  timeoutMs?: number;
  tier?: Tier;
  effort?: string | null;
  route?: Route;
  tools?: Tool[];
  connectionEnv?: Record<string, string>;
  private?: boolean;
};
export type RoleResult = RunResult & { contextTokens: number; ranOn: string };

/** A one-shot role run. With `reply`, its answer is a value of that shape (src/harness/reply.ts): `reply` on the
 *  result, checked; a run whose answer doesn't fit fails, with why. */
export function runRole<S extends TSchema>(c: AgentCtx, o: RoleOpts & { reply: S }): Omit<RoleResult, "reply"> & { reply?: Static<S> };
export function runRole(c: AgentCtx, o: RoleOpts): RoleResult;
export function runRole(c: AgentCtx, o: RoleOpts & { reply?: TSchema }): RoleResult {
  const ctx = compile(c, o);
  const prompt = [ctx.prompt, o.input].filter(Boolean).join("\n\n");
  const tier = o.tier ?? ctx.role.tier;
  if (o.route && !c.harness) {
    const why = !installed(o.route.harness)
      ? `${adapter(o.route.harness).label} isn't installed`
      : o.private && !keepsPrivate(c.cfg, o.route)
        ? `${routeText(o.route)} isn't known not to train on what it's sent`
        : routeBlocked(c, o.route);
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
  // A harness given by the caller (tests) runs as is. Otherwise the role's routes in order: a route whose connection
  // is held, or whose run says the agent is down, falls through to the next. A ticket's own configuration is its
  // worker's, never applied to a one-shot role.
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
          const on = usable.filter(
            (x) =>
              !layerOff(c.cfg, x, { custom: modelInfo(x).custom, supported: modelInfo(x).efforts }) &&
              (!o.private || keepsPrivate(c.cfg, x)),
          );
          const free = on.filter((x) => !heldWhy(c, x));
          return (free.length ? free : on.slice(0, 1)).map((x) => ({
            h: harnessByName(c.cfg, x.harness),
            model: legacy ? undefined : harnessModel(x),
            label: routeText(x),
            route: x,
            effort: effortFor(c.cfg, x, (o.effort ?? null) as EffortLevel | null, modelInfo(x).efforts),
          }));
        })();
  if (!tries.length && o.private)
    return {
      ok: false,
      text: "",
      usage: { ...NO_USAGE },
      model: null,
      ms: 0,
      error: `not run: ${privateBlocked(c, ctx.role.name) ?? "no configuration that keeps it private can run"}`,
      contextTokens: ctx.tokens,
      ranOn: "",
    };
  if (!tries.length) throw new HarnessError(`no route for ${ctx.role.name} has its harness installed (radar models)`);
  let last: RunResult | null = null;
  let ranOn = tries[0]?.label ?? "";
  for (const [i, t] of tries.entries()) {
    ranOn = t.label;
    const log = c.log.with({ role: ctx.role.name, harness: t.h.name, ...(o.ticket ? { task: o.ticket.id } : {}) });
    log.info("agent.run", `running ${ctx.role.name} on ${t.label} (${ctx.tokens} tokens of context)`);
    // A harness that holds a run to a schema gets it; any other is asked for the shape in the prompt.
    const held = !!o.reply && !!adapterOf(t.h.name)?.supports.reply;
    const raw = t.h.runHeadless({
      role: ctx.role.name,
      system: ctx.system,
      prompt: o.reply && !held ? `${prompt}\n\n${replyAsk(o.reply)}` : prompt,
      ...(held && o.reply ? { reply: jsonSchema(o.reply) } : {}),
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
    const r = o.reply && raw.ok ? checked(o.reply, raw) : raw;
    if (raw.ok && !r.ok) log.warn("agent.reply", `${ctx.role.name}'s answer on ${t.label} wasn't usable: ${r.error}`);
    // The usage ledger: starting context by section, then requests and tool calls from the transcript, then the cost.
    const id = o.ticket?.id ?? null;
    const epoch = o.ticket ? o.ticket.claim_epoch : null;
    let tags: Tags | undefined;
    try {
      tags = usageTags(c.db, id, epoch, {
        role: ctx.role.name,
        stage: o.stage ?? null,
        workflow: o.workflow ?? null,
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
    // Agent down: record the agent_exit holds are read from, so the connection is held for everyone. A one-shot isn't
    // a run, so the event names no ticket and costs none an attempt; the ticket it was for rides in the payload.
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

/** A run with its answer read as `schema` (`reply`), or failed with why it doesn't fit. */
function checked(schema: TSchema, r: RunResult): RunResult {
  const v = readReply(schema, r);
  return v.ok ? { ...r, reply: v.value } : { ...r, ok: false, error: `unusable reply: ${v.error}`, reply: undefined };
}
