// The worker API boundary: everything a worker's run asks of the hub (the machine that holds the database, the
// conductor, the vault and the forge), behind one interface. The run itself (the checkout, the agent, its output, the
// stuck detector) happens wherever the code is; this is how it reports back.
//
//   LocalWorkerApi   a worker on the hub itself: the same functions, called directly
//   RemoteWorkerApi  a worker on another machine (src/node/): the same calls over HTTP, through its node
//
// The run loop (runAgent in worker.ts) depends only on this. Every mutating call is fenced by the run's epoch: a run
// whose claim has moved on changes nothing. Over HTTP each call also carries an idempotency key, so a retry is safe.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compile } from "../context/compile.ts";
import { event } from "../data/db.ts";
import { handedBack as handedBackRun, releasedBy as lastReleasedBy } from "../data/queries/conductor.ts";
import * as workers from "../data/tables/workers.ts";
import { githubReadEnv, READ_TOKEN_NOTE } from "../forge/github/read-token.ts";
import { effortFor } from "../harness/catalog.ts";
import type { Ledger, Tool, Usage } from "../harness/harness.ts";
import { connectionEnv, recordUsage } from "../harness/index.ts";
import { isSmall } from "../harness/pick.ts";
import { adapter, installed, modelInfo } from "../harness/registry.ts";
import { accountOf, isScriptRoute, parseRoute, type Route, routesFor, routeText, SCRIPT_ROUTE } from "../harness/routes.ts";
import type { Tier } from "../lib/config.ts";
import type { EffortLevel } from "../lib/effort.ts";
import { readLayered } from "../lib/layers.ts";
import { BIN } from "../lib/self.ts";
import { codeStamp } from "../lib/version.ts";
import { markHealthy } from "../machines/health.ts";
import { packSkills, type ShippedSkill } from "../node/skills.ts";
import { decide } from "../policy/policy.ts";
import { slotOfTicket } from "../pool/pool.ts";
import { findRepo, landing } from "../pool/repos.ts";
import { loadRole, variantPath } from "../roles/roles.ts";
import { allValues } from "../secrets/vault.ts";
import { conventionsFor, draftPath } from "../tasks/pr-draft.ts";
import { riskOf } from "../tasks/risk.ts";
import { chooseRole } from "../tasks/stage-roles.ts";
import { getTicket, heartbeat, mustGet, type Ticket, TicketError } from "../tasks/tickets.ts";
import { contextRows, recordContext, recordLedger, usageTags } from "../usage/ledger.ts";
import { type LiveSnapshot, recordLive } from "../usage/live-context.ts";
import { scriptCommands } from "./script.ts";
import { SMALL_NOTE, specOf } from "./small.ts";
import { appendOutput, deliver } from "./tell.ts";
import { banner, finishRun, howTo, recordExit, runAgent, type WorkerCtx } from "./worker.ts";

/** What a run needs to start its agent, compiled where the database is. */
export type StartInfo = {
  ticket: Ticket;
  role: string;
  /** The version of the role it runs as, when an experiment chose one; null for the role as written. */
  variant?: string | null;
  /** The top of the worker's tab. */
  banner: string;
  system: string;
  prompt: string;
  tokens: number;
  rules: number;
  tools: Tool[];
  tier: Tier;
  /** The configuration it runs on (src/harness/routes.ts). */
  route: string;
  effort: EffortLevel | null;
  level: { risk: string; effort: string };
  /** What the connection needs in the agent's environment (a key from the vault, or keys withheld). */
  env: Record<string, string>;
  /** Secrets to mask in what the worker prints, by name: the vault's on the hub; only this run's keys on a node. */
  secrets: Record<string, string>;
  /** The role's definition, for the policy where the agent runs (a node has only the app's defaults). */
  roleFile: string | null;
  /** On a worker machine: the role's skill folders, which the prompt names by the hub's paths (src/node/skills.ts). */
  skills?: ShippedSkill[];
  /** How long the run may last before Radar stops it: set for small models (src/conductor/small.ts). */
  timeLimitMs?: number | null;
  /** A script role's run (src/conductor/script.ts): its commands, each with why the policy refuses it (or null), run
   *  instead of an agent. Absent for an agent's run. */
  script?: { command: string; refused: string | null }[];
};

/** How a run ended, for the hand-back. */
export type RunEnd = {
  code: number;
  /** The harness's session id, when its stream named one: the usage ledger's rows for the run carry it too. */
  session?: string | null;
  why: string;
  /** The harness reported a failed model call that nothing after it cleared (pi and Codex can still exit 0). */
  harnessError: string;
  /** Radar stopped it, and why. */
  stopped: string | null;
  /** It ran a script role's commands, not an agent. */
  script?: boolean;
  /** The exit code a script's command ended it with; absent when a refusal or a stop ended it. */
  scriptExit?: number;
  /** What stopped it: the stuck detector, the run's spending limit (on a worker machine), the run losing the hub
   *  (its node cut off past its lease, or its daemon gone), or the agent going silent past workerIdleMinutes. */
  stopKind?: "stuck" | "spend" | "cut-off" | "setup" | "requested" | "taken" | "time" | "idle";
  /** The checkout step that failed before the agent started (src/pool/steps.ts), with what it printed. */
  setup?: { step: string; output: string };
  lastWords: string;
  /** The agent's final message, as its harness's stream reports it (StreamFold's text); absent when it has none. */
  reply?: string;
  /** Its last steps, for a stopped run's handoff. */
  steps: string[];
  usage: Usage;
  model: string | null;
  ms: number;
  /** The checkout the code is in (a worker on the hub: its slot); null on a node, whose branch was pushed. */
  cwd: string | null;
};

/** "taken-back": the claim was released under our epoch by someone other than this run (the lead or the person ran
 *  `radar done <id>` on it), so the agent must stop: its checkout is no longer its own. */
export type Beat = "ok" | "handed-back" | "taken-back" | "lost";

export interface WorkerApi {
  readonly ticket: string;
  readonly epoch: number;
  /** Compiles the run's context for the checkout at `cwd` and picks up messages left for an earlier run. */
  start(o: { cwd: string; inSlot: boolean; draftPath: string }): Promise<StartInfo>;
  /** Renews the lease; `ms` promises it further (a long install or review). */
  heartbeat(ms?: number): Promise<Beat>;
  /** What the worker printed, for `radar peek` and the ticket page. */
  output(lines: string[]): Promise<void>;
  /** Events that happened where the agent runs (a secret seen, a stuck warning, a refused call). */
  events(evs: { kind: string; payload: Record<string, unknown> }[]): Promise<void>;
  /** The run's requests and tool calls, from its harness's transcript (the usage ledger). */
  usage(l: Ledger): Promise<void>;
  /** The agent's live context as its stream says now (src/usage/live-context.ts). Optional: best effort, and a
   *  failure is never the run's. */
  live?(s: LiveSnapshot): Promise<void>;
  /** Records the run's usage and how it exited. Returns the exit code that counts (a clean exit after a failed model
   *  call is a failure, unless the work was handed back) and whether it died quick (the agent's fault, not the
   *  ticket's). */
  ended(e: RunEnd): Promise<{ quick: boolean; code: number }>;
  /** Hands the ticket on: through the review gate if the agent handed back code, else back as the exit says. */
  finish(e: RunEnd & { quick: boolean }): Promise<void>;
}

/** A worker on the hub itself. */
export class LocalWorkerApi implements WorkerApi {
  readonly ticket: string;
  readonly epoch: number;
  private readonly c: WorkerCtx;
  private route: Route | null = null;
  private role = "";
  private tokens = 0;
  private effort: EffortLevel | null = null;
  /** The code on disk when the worker started (codeStamp), when it runs as its own process: a hand-back after the code
   *  changed runs in a fresh process on the new code. */
  private readonly stamp: string | null;
  constructor(c: WorkerCtx, ticket: string, epoch: number, o: { stamp?: string | null } = {}) {
    this.c = c;
    this.ticket = ticket;
    this.epoch = epoch;
    this.stamp = o.stamp ?? null;
  }

  async start(o: { cwd: string; inSlot: boolean; draftPath: string }): Promise<StartInfo> {
    return startInfo(this.c, this.ticket, this.epoch, o, (s) => {
      this.route = parseRoute(s.route);
      this.role = s.role;
      this.tokens = s.tokens;
      this.effort = s.effort;
    });
  }

  async heartbeat(ms = this.c.cfg.leaseMs): Promise<Beat> {
    return beat(this.c, this.ticket, this.epoch, ms);
  }

  async output(lines: string[]): Promise<void> {
    for (const l of lines) appendOutput(this.c.home, this.ticket, this.epoch, l);
  }

  async events(evs: { kind: string; payload: Record<string, unknown> }[]): Promise<void> {
    for (const e of evs) event(this.c.db, `agent:worker-${this.ticket}`, e.kind, this.ticket, e.payload);
  }

  async usage(l: Ledger): Promise<void> {
    // Tagged with the run's own role and configuration (its start said them), else its workers row's.
    const tags = usageTags(this.c.db, this.ticket, this.epoch, {
      ...(this.role ? { role: this.role } : {}),
      ...(this.route ? { route: { ...this.route, effort: this.effort ?? this.route.effort } } : {}),
      harness: l.harness ?? null,
    });
    recordLedger(this.c.db, this.ticket, this.epoch, l, tags);
  }

  /** Settles the hand-back in a fresh process (`radar node finish-run --here`), so the review gate, the push and the
   *  PR run on the code on disk, whose database may have moved on under this process. False when it didn't run there and
   *  the run is still this worker's to settle. */
  private finishOnNewCode(e: RunEnd & { quick: boolean }): boolean {
    const log = this.c.log.with({ task: this.ticket });
    const dir = join(this.c.home.root, "tmp", "finish");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${this.ticket}-${this.epoch}.json`);
    writeFileSync(file, JSON.stringify(e));
    log.info("worker.finish_on_new_code", "Radar's code changed since this worker started: its hand-back runs on the new code");
    const r = spawnSync(
      process.execPath,
      [BIN, "node", "finish-run", this.ticket, "--epoch", String(this.epoch), "--end", file, "--here"],
      {
        stdio: "inherit",
        env: { ...process.env, RADAR_HOME: this.c.home.root },
      },
    );
    rmSync(file, { force: true });
    if (r.status === 0) return true;
    const t = getTicket(this.c.db, this.ticket);
    const ours = t?.status === "in_progress" && Boolean(t.claimed_by) && t.claim_epoch === this.epoch;
    log.warn(
      "worker.finish_on_new_code_failed",
      `the hand-back on the new code exited ${r.status ?? r.signal}${ours ? ": settling it here" : ""}`,
    );
    return !ours;
  }

  async live(s: LiveSnapshot): Promise<void> {
    recordLive(this.c.db, this.ticket, this.epoch, s);
  }

  async ended(e: RunEnd): Promise<{ quick: boolean; code: number }> {
    return endedRun(this.c, this.ticket, this.epoch, { route: this.route, role: this.role, tokens: this.tokens, effort: this.effort }, e);
  }

  async finish(e: RunEnd & { quick: boolean }): Promise<void> {
    if (this.stamp && codeStamp() !== this.stamp && this.finishOnNewCode(e)) return;
    // The hand-back (the review gate, the push) runs synchronously, so the run's heartbeat timer can't fire meanwhile:
    // it renews the claim itself before each long step.
    finishRun(this.c, this.ticket, this.epoch, e, (ms) => {
      try {
        beat(this.c, this.ticket, this.epoch, ms ?? this.c.cfg.leaseMs);
      } catch {}
    });
  }
}

/** Compiles a run's start, shared by both implementations (the remote one calls it on the hub). `cwd` and
 *  `draftPath` are where the worker is, which on a node isn't a path on the hub. */
export function startInfo(
  c: WorkerCtx,
  id: string,
  epoch: number,
  o: { cwd: string; inSlot: boolean; draftPath: string; remote?: boolean },
  keep?: (s: StartInfo) => void,
): StartInfo {
  const ticket = mustGet(c.db, id);
  if (ticket.status !== "in_progress" || !ticket.claimed_by || ticket.claim_epoch !== epoch)
    throw new Error(`${id} isn't claimed under epoch ${epoch} (it's ${ticket.status}, epoch ${ticket.claim_epoch}); not starting`);
  // The run got this far, so its machine readied the repo's checkout: any earlier failure there is over.
  if (ticket.repo && o.inSlot) {
    const machine = workers.get(c.db, { ticket: id, epoch })?.machine;
    markHealthy(c.db, machine ?? "local", ticket.repo);
  }
  // The role the conductor chose for this run (its workers row); started by hand, the one its stage would run.
  const roleName = workers.get(c.db, { ticket: id, epoch })?.role ?? chooseRole(c, { ticket }).role;
  const repoRow = ticket.repo ? findRepo(c.db, ticket.repo) : null;
  const lands = repoRow
    ? {
        ...landing(c.db, repoRow, ticket),
        onto: ticket.base ?? repoRow.base,
        pushes: repoRow.push_on !== "never" && Boolean(repoRow.push_remote),
      }
    : undefined;
  const conventions = o.inSlot && ticket.repo && lands?.land !== "local" ? conventionsFor(c.home, ticket.repo) : "";
  // Messages left for an earlier run that ended before it read them (radar tell): this run starts with them.
  const leftOver = deliver(c.db, id, epoch, "at start");
  // The plan a frontier model wrote for this ticket, when it runs on a small model (src/conductor/small.ts).
  const plan = specOf(c.db, id);
  const level = riskOf(c.db, ticket);
  // The version of its role an advisor chose for this run (an experiment's challenger), from its workers row. A worker
  // machine gets the version's text as the role's file (roleFile), so its hooks load it by the role's name.
  const variant = workers.get(c.db, { ticket: id, epoch })?.variant ?? null;
  const role = loadRole(c.home, roleName, variant);
  if (role.script) {
    // Checked here, where the policy and the role's file are, against the run's own stage, as each command an agent
    // runs is (src/hook/hook.ts).
    const stage = workers.get(c.db, { ticket: id, epoch })?.stage ?? null;
    const script = scriptCommands(roleName, role.script).map((command) => {
      const d = decide({ tool: "bash", name: "Bash", input: { command }, cwd: o.cwd }, role, c.home, {
        attribution: c.cfg.attribution,
        stage,
      });
      return { command, refused: d.allow ? null : d.reason };
    });
    const s: StartInfo = {
      ticket,
      role: roleName,
      variant: o.remote ? null : variant,
      banner: banner(c.db, ticket, roleName, o.cwd),
      system: "",
      prompt: "",
      tokens: 0,
      rules: 0,
      tools: role.tools,
      tier: role.tier,
      route: routeText(SCRIPT_ROUTE),
      effort: null,
      level,
      env: {},
      secrets: o.remote ? {} : Object.fromEntries(allValues(c)),
      roleFile: null,
      script,
    };
    keep?.(s);
    return s;
  }
  const ctx = compile(c, {
    role: roleName,
    variant,
    ticket,
    howTo: howTo(ticket, o.cwd, o.inSlot, c.cfg.attribution, o.draftPath, level, lands, {
      remote: o.remote,
      noShell: !role.tools.includes("bash"),
    }),
    extra: {
      ...(conventions
        ? {
            "How this repo's pull requests are written": `## How this repo's pull requests are written\n${conventions}\n\nA section or title part for the team's issue holds the team's issue, or is left out when there's none: never this ticket's id, which Radar refuses to send.`,
          }
        : {}),
      ...(leftOver ? { "Messages for you": `## Messages for you\n${leftOver}` } : {}),
      ...(plan && !plan.from.endsWith("'s brief")
        ? {
            "The plan": plan.superseded
              ? `## The plan (${plan.from})\nWritten for this ticket by a frontier model. A proposal of yours to do it another way was accepted since (see your handoff): follow that where it differs. Radar no longer holds your change to the plan's files and size.\n\n${plan.text}`
              : `## The plan (${plan.from})\nWritten for this ticket by a frontier model. Follow it exactly: Radar checks your change against its files and size before anyone reviews it.\n\n${plan.text}`,
          }
        : {}),
    },
  });
  // The route the conductor chose (the workers row); started by hand, the role's first route (src/harness/routes.ts).
  const chosen = workers.get(c.db, { ticket: id, epoch })?.route;
  const route = process.env.RADAR_ROUTE
    ? parseRoute(process.env.RADAR_ROUTE)
    : chosen
      ? parseRoute(chosen)
      : (routesFor(c.cfg, roleName, ctx.role.tier, installed, ticket.model ?? null).routes[0] as Route);
  // The ticket's effort, moved to the nearest level this model has and you've left switched on (src/harness/catalog.ts).
  const effort = effortFor(c.cfg, route, level.effort as EffortLevel, modelInfo(route).efforts);
  // A worker machine gets no GitHub token at all; here, a read-only one when it's set (src/forge/github/read-token.ts).
  const github = o.remote ? {} : githubReadEnv(c);
  const env = { ...connectionEnv(c, route), ...github };
  // What the run pays before it does anything, by section (the usage ledger). Never in the way of the run.
  try {
    recordContext(c.db, id, epoch, contextRows(ctx), usageTags(c.db, id, epoch, { role: roleName, route: { ...route, effort } }));
  } catch (e) {
    c.log.warn("usage.context", `couldn't record ${id}'s starting context: ${(e as Error).message}`);
  }
  // A limit of the harness itself, for an agent that changes files (Claude Code's on .claude/).
  const note = ctx.role.readOnly ? undefined : adapter(route.harness).workerNote;
  const small = isSmall(c.cfg, route);
  const notes = [
    note ? `## ${adapter(route.harness).label}\n${note}` : "",
    github.GH_TOKEN ? `## GitHub\n${READ_TOKEN_NOTE}` : "",
    small && !ctx.role.readOnly ? `## Working on a small model\n${SMALL_NOTE}` : "",
  ].filter(Boolean);
  const s: StartInfo = {
    ticket,
    role: roleName,
    variant: o.remote ? null : variant,
    banner: banner(c.db, ticket, roleName, o.cwd),
    system: [ctx.system, ...notes].join("\n\n"),
    prompt: ctx.prompt,
    tokens: ctx.tokens,
    rules: ctx.rules.length,
    tools: ctx.role.tools,
    tier: ctx.role.tier,
    route: routeText(route),
    effort,
    level,
    env,
    secrets: o.remote ? Object.fromEntries(Object.entries(env).filter(([, v]) => v.length >= 8)) : Object.fromEntries(allValues(c)),
    roleFile: o.remote
      ? variant
        ? readFileSync(variantPath(c.home, variant), "utf8")
        : readLayered(c.home, "roles", `${roleName}.md`)
      : null,
    ...(o.remote ? { skills: packSkills(c.home, ctx.role) } : {}),
    ...(small && c.cfg.smallRunMinutes > 0 ? { timeLimitMs: c.cfg.smallRunMinutes * 60_000 } : {}),
  };
  keep?.(s);
  return s;
}

/** A heartbeat, and what a failed one means: the agent handing the ticket back itself (`radar done`) releases the
 *  claim but keeps its epoch, which is success; anyone else releasing it under our epoch took it back; a newer claim
 *  means the run lost it. A write that failed while the claim is still ours (a busy database) throws: the claim
 *  stands, and the next beat renews it. */
export function beat(c: WorkerCtx, id: string, epoch: number, ms: number): Beat {
  try {
    heartbeat(c.db, id, epoch, ms);
    return "ok";
  } catch (e) {
    const now = getTicket(c.db, id);
    if (!now || now.claim_epoch !== epoch) return "lost";
    if (now.claimed_by) throw e;
    return releasedBy(c.db, id, epoch) === `agent:worker-${id}` ? "handed-back" : "taken-back";
  }
}

/** Who released the claim `epoch` of `id`, from the event log. */
export function releasedBy(db: WorkerCtx["db"], id: string, epoch: number): string | null {
  return lastReleasedBy(db, id, epoch) ?? null;
}

/** Records a run's usage and exit, and settles its exit code. */
export function endedRun(
  c: WorkerCtx,
  id: string,
  epoch: number,
  run: { route: Route | null; role: string; tokens: number; effort: EffortLevel | null; harness?: string },
  e: RunEnd,
): { quick: boolean; code: number } {
  const harness = run.harness ?? run.route?.harness ?? "custom";
  const script = Boolean(e.script) || isScriptRoute(run.route);
  // Bookkeeping: a failed write here (a schema problem) is logged, never the run's failure.
  try {
    recordUsage(
      c.db,
      harness,
      run.role,
      id,
      { usage: e.usage, model: e.model ?? run.route?.model ?? null, ms: e.ms, session: e.session ?? undefined },
      run.tokens,
      run.route,
      run.effort,
      { epoch },
    );
  } catch (err) {
    c.log.warn("usage.not_recorded", `${id}#${epoch}: ${(err as Error).message}`);
  }
  // pi and Codex can exit 0 though their last model call failed (no credits, a rate limit, a bad model id): unless the
  // work was already handed back, that's a failed run, and its reason decides whether the connection is held.
  const handedBack = handedBackRun(c.db, id, epoch);
  const code = e.code === 0 && e.harnessError && !handedBack && getTicket(c.db, id)?.claimed_by ? 1 : e.code;
  const quick = recordExit(c, id, {
    code,
    ms: e.ms,
    usd: e.usage.costUsd,
    why: e.why,
    stopped: Boolean(e.stopped),
    script,
    ...(run.route ? { account: accountOf(run.route), route: routeText(run.route) } : {}),
  });
  return { quick, code };
}

/** A worker on the hub: its slot was leased by the conductor; it reports through the local API. */
export async function runWorker(c: WorkerCtx, id: string, epoch: number): Promise<number> {
  const t = mustGet(c.db, id);
  if (t.status !== "in_progress" || !t.claimed_by || t.claim_epoch !== epoch)
    throw new TicketError(`${id} isn't claimed under epoch ${epoch} (it's ${t.status}, epoch ${t.claim_epoch}); not starting`);
  const api = new LocalWorkerApi(c, id, epoch, { stamp: codeStamp() });
  return runAgent(c, api, { slot: slotOfTicket(c.db, id), draftPath: draftPath(c.home, id) });
}
