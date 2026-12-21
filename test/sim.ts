// The incident simulator: a temp Radar (home, database, a repo with a checkout pool) driven through the real
// conductor, PR follower, worker hand-back and lead commands, with GitHub, Herdr, the agent and the clock played by the
// scenario. Workers open in panes through the real launcher (src/herdr/launcher.ts), on an in-memory Herdr.

import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ConductorCtx, tick } from "../src/conductor/conductor.ts";
import { handBack } from "../src/conductor/handback.ts";
import { checkLimit, resetLimitChecks } from "../src/conductor/limit-check.ts";
import { askFromWorker, finishRun, handBackExit, recordExit } from "../src/conductor/worker.ts";
import { endedRun, LocalWorkerApi } from "../src/conductor/worker-api.ts";
import { event } from "../src/data/db.ts";
import * as herdrPanes from "../src/data/tables/herdr-panes.ts";
import type { PrSnap } from "../src/forge/forge.ts";
import { claudeTranscript } from "../src/harness/claude/index.ts";
import { grokPromptHistory } from "../src/harness/grok/index.ts";
import { type Ledger, NO_USAGE, type Usage } from "../src/harness/harness.ts";
import { parseRoute } from "../src/harness/routes.ts";
import { HerdrLauncher } from "../src/herdr/launcher.ts";
import { handleHook } from "../src/hook/hook.ts";
import { answerAsk } from "../src/inbox/asks.ts";
import { checkInvariants, type Violation } from "../src/invariants/invariants.ts";
import { LeadSessions, recordLeadStart } from "../src/lead/sessions.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { durationMs, iso, nowMs, setClock, setSystemOffset } from "../src/lib/time.ts";
import { addRepo, slotOfTicket } from "../src/pool/pool.ts";
import { acceptWithRound } from "../src/prs/accept.ts";
import { getPr, queueRound, syncPrs } from "../src/prs/prs.ts";
import { finish } from "../src/tasks/finish.ts";
import { claim, createTicket, getTicket, heartbeat, patchTicket, setStatus, type Ticket, waitsForWorker } from "../src/tasks/tickets.ts";
import { foldLead } from "../src/usage/lead.ts";
import { FakeGitHub, FakeHerdr, FakeLeadChild, FakeLeadTab, snap } from "./fakes.ts";
import { type World, world } from "./helpers.ts";

/** How a worker's run ends. `limit`/`loggedOut` are the agent's own words, as Claude Code prints them. */
export type RunEnd =
  | { done: true } // the worker handed back (radar done)
  | { propose: string } // a read-only pass handed back a proposal (radar done --outcome propose)
  | { alreadyDone: string } // the worker found nothing left to do (radar done --outcome already-done)
  | { exit: number; why?: string; ms?: number; usd?: number }; // the agent process exited without handing back

export class Sim {
  readonly w: World;
  readonly gh = new FakeGitHub();
  readonly herdr = new FakeHerdr();
  readonly launcher: HerdrLauncher;
  readonly c: ConductorCtx;
  readonly prc: Parameters<typeof syncPrs>[0];

  constructor(o: {
    start: string;
    poolSize?: number;
    maxWorkers?: number;
    systemOffsetMin?: number | null;
    routes?: Record<string, string[]>;
    catalog?: import("../src/harness/catalog.ts").CatalogSettings;
    /** Scheduled jobs (none by default). */
    schedule?: import("../src/lib/config.ts").Config["schedule"];
    /** General's level, and every stream's without its own (config autonomy). */
    autonomy?: number;
    /** What starts a round on a PR (config prShepherdOn). */
    prShepherdOn?: import("../src/lib/config.ts").Config["prShepherdOn"];
    /** The repo is on the fake git host (acme/app): a change that passes review opens its PR there. */
    host?: boolean;
  }) {
    this.host = o.host ?? false;
    setClock(Temporal.Instant.from(o.start).epochMilliseconds);
    setSystemOffset(o.systemOffsetMin === undefined ? null : o.systemOffsetMin);
    this.w = world();
    addRepo(this.w.pc, { path: this.w.clone, pool_size: o.poolSize ?? 3 });
    const cfg = {
      ...this.w.cfg,
      maxWorkers: o.maxWorkers ?? 3,
      prPowers: "push-reply" as const,
      harness: "claude" as const,
      ...(o.routes ? { routes: o.routes } : {}),
      ...(o.catalog ? { catalog: o.catalog } : {}),
      ...(o.schedule ? { schedule: o.schedule } : {}),
      ...(o.autonomy !== undefined ? { autonomy: o.autonomy } : {}),
      ...(o.prShepherdOn ? { prShepherdOn: o.prShepherdOn } : {}),
    };
    const log = consoleLogger("sim", "off");
    this.launcher = new HerdrLauncher(this.herdr, cfg.workspace, this.w.home.root, this.w.db);
    this.c = {
      db: this.w.db,
      home: this.w.home,
      cfg,
      log,
      launcher: this.launcher,
      workCommand: (id, e) => `radar work ${id} --epoch ${e}`,
      available: () => true,
      gh: this.gh,
    };
    this.prc = { db: this.w.db, home: this.w.home, cfg, log, gh: this.gh, slugOf: () => "acme/app" };
  }

  get db() {
    return this.w.db;
  }
  now() {
    return nowMs();
  }
  /** Moves the clock: "90s", "10m", "2h" or ms. */
  advance(d: string | number) {
    setClock(nowMs() + (typeof d === "number" ? d : durationMs(`PT${d.toUpperCase()}`)));
  }

  ticket(title: string, o: { branch?: string; status?: "todo" | "backlog" } = {}): Ticket {
    const t = createTicket(this.db, "human:sim", { title, repo: "clone", status: o.status ?? "todo" });
    if (o.branch) this.db.prepare("UPDATE tickets SET branch = ? WHERE id = ?").run(o.branch, t.id);
    return getTicket(this.db, t.id) as Ticket;
  }
  get(id: string) {
    return getTicket(this.db, id) as Ticket;
  }
  /** What a worker's run is handed (the hub's side of `radar work`). */
  readonly host: boolean;
  get wc() {
    const wc = { db: this.db, home: this.w.home, cfg: this.c.cfg, log: this.c.log };
    return this.host ? { ...wc, gh: this.gh, slugOf: () => "acme/app" } : wc;
  }
  /** The pane Radar recorded for a run of `id` (its current claim's, unless `epoch` is given). */
  paneOf(id: string, epoch = this.get(id).claim_epoch) {
    return herdrPanes.find(this.db, { kind: "worker", ticket: id, epoch });
  }
  /** Whether the ticket waits for a worker: queued, or its run asked for one. */
  queued(id: string): boolean {
    return waitsForWorker(this.get(id));
  }
  running(): string[] {
    return (
      this.db.prepare("SELECT id FROM tickets WHERE status = 'in_progress' AND claimed_by IS NOT NULL ORDER BY id").all() as {
        id: string;
      }[]
    ).map((r) => r.id);
  }

  /** Workers that have gone silent (their process hung): they stop heart-beating, so their lease runs out. */
  readonly silent = new Set<string>();
  /** One conductor tick: running workers heartbeat (as their processes do), then the conductor reaps, starts ready
   *  tickets (or holds). Returns the tickets it started. */
  async tick(): Promise<string[]> {
    for (const t of this.db
      .prepare("SELECT id, claim_epoch FROM tickets WHERE status = 'in_progress' AND claimed_by IS NOT NULL")
      .all() as {
      id: string;
      claim_epoch: number;
    }[])
      if (!this.silent.has(t.id)) heartbeat(this.db, t.id, t.claim_epoch, this.c.cfg.leaseMs);
    return (await tick(this.c, nowMs())).started;
  }
  /** Ticks every `step` for `span`, returning everything started along the way. */
  async run(span: string, step = "1m"): Promise<string[]> {
    const end = nowMs() + durationMs(`PT${span.toUpperCase()}`);
    const started: string[] = [];
    while (nowMs() < end) {
      started.push(...(await this.tick()));
      this.advance(step);
    }
    return started;
  }

  /** A worker starts on `id` the way the conductor claims it, without a checkout (for PR branches the temp repo
   *  doesn't have). Conductor-driven starts go through tick(). */
  start(id: string) {
    claim(this.db, "conductor", id, `sim-${id}`, 3_600_000);
  }
  /** A whole round: a worker starts on the ticket and hands back. */
  work(id: string, how: RunEnd = { done: true }) {
    this.start(id);
    this.end(id, how);
  }

  /** Ticks every 10s until something starts (at most `span`), and returns what that one tick started. */
  async nextStart(span = "15m"): Promise<string[]> {
    const end = nowMs() + durationMs(`PT${span.toUpperCase()}`);
    while (nowMs() < end) {
      const s = await this.tick();
      if (s.length) return s;
      this.advance("10s");
    }
    return [];
  }

  /** A running worker's run ends. */
  end(id: string, how: RunEnd): void {
    const t = this.get(id);
    if (t.status !== "in_progress" || !t.claimed_by) throw new Error(`sim: ${id} isn't running (it's ${t.status})`);
    const wc = { db: this.db, home: this.w.home, cfg: this.c.cfg, log: this.c.log };
    // The account the conductor started it on, as the worker records it (src/harness/routes.ts).
    const on = this.db.prepare("SELECT route, account, started_at FROM workers WHERE ticket = ? AND epoch = ?").get(id, t.claim_epoch) as
      | { route: string | null; account: string | null; started_at: number }
      | undefined;
    const acct = on?.account ? { account: on.account, route: on.route ?? undefined } : {};
    // How long the run went, by the clock (a run the conductor didn't start: ten minutes).
    const ran = on ? nowMs() - on.started_at : 600_000;
    if ("done" in how) {
      recordExit(wc, id, { code: 0, ms: ran, usd: 1.2, why: "", ...acct });
      finish(wc, `agent:worker-${id}`, id, t.claim_epoch, "review", { handoff: "Done." });
    } else if ("propose" in how || "alreadyDone" in how) {
      const outcome = "propose" in how ? "propose" : "already-done";
      this.db.prepare("UPDATE tickets SET outcome = ? WHERE id = ?").run(outcome, id);
      recordExit(wc, id, { code: 0, ms: ran, usd: 0.8, why: "", ...acct });
      finish(wc, `agent:worker-${id}`, id, t.claim_epoch, "review", {
        handoff: "propose" in how ? how.propose : how.alreadyDone,
        decide: true,
      });
    } else {
      const quick = recordExit(wc, id, { code: how.exit, ms: how.ms ?? 1_500, usd: how.usd ?? 0, why: how.why ?? "", ...acct });
      handBackExit(wc, id, t.claim_epoch, { code: how.exit, why: how.why ?? "", quick });
    }
  }

  /** A running worker's checkout step fails before its agent starts, as the worker reports it (src/pool/steps.ts):
   *  the hub's own settling of it (finishRun). */
  setupFails(id: string, step: string, output: string) {
    const t = this.get(id);
    const why = `the checkout's ${step} step failed (exit 1)`;
    finishRun(this.wc, id, t.claim_epoch, {
      code: 1,
      why,
      harnessError: "",
      stopped: why,
      stopKind: "setup",
      setup: { step, output },
      lastWords: "",
      steps: [],
      usage: NO_USAGE,
      model: null,
      ms: 4_000,
      cwd: null,
      quick: true,
    });
  }

  /** The running worker's agent exits on its own with `code`, its harness reporting `reply` as its final message: the
   *  worker's real end of a run (the local worker API's ended, then finish: the hub's finishRun, in its checkout). */
  async exits(id: string, o: { reply: string; code?: number; usd?: number }) {
    const t = this.get(id);
    const slot = slotOfTicket(this.db, id);
    const api = new LocalWorkerApi(this.wc, id, t.claim_epoch);
    const end = {
      code: o.code ?? 0,
      why: "",
      harnessError: "",
      stopped: null,
      lastWords: o.reply,
      reply: o.reply,
      steps: [],
      usage: { ...NO_USAGE, costUsd: o.usd ?? 0.4 },
      model: null,
      ms: 1_200_000,
      cwd: slot?.path ?? null,
    };
    const { quick } = await api.ended(end);
    await api.finish({ ...end, quick });
  }

  /** The running worker on `id` hands back itself (`radar done` from its run): the real hand-back, checks and all. */
  handBack(id: string, o: { handoff: string; outcome?: "already-done" | "propose" | "blocked"; to?: "review" | "todo" }) {
    const t = this.get(id);
    recordExit(this.wc, id, { code: 0, ms: 300_000, usd: 0.5, why: "" });
    return handBack({ ...this.wc, actor: `agent:worker-${id}` }, id, {
      to: o.to ?? "review",
      handoff: o.handoff,
      outcome: o.outcome ?? null,
      own: true,
      epoch: t.claim_epoch,
      remote: null,
      remoteFiles: [],
    });
  }

  /** A running worker's run ends with its agent's report, as the worker sends it (src/conductor/worker.ts): the run's
   *  requests from its harness's report when it keeps one (the worker API's usage()), then its usage and exit
   *  (endedRun, which the local API and the hub both call), then its hand-back. */
  async report(id: string, o: { usage: Usage; session?: string | null; model?: string | null; ms?: number; ledger?: Ledger | null }) {
    const t = this.get(id);
    const wc = { db: this.db, home: this.w.home, cfg: this.c.cfg, log: this.c.log };
    const on = this.db.prepare("SELECT route FROM workers WHERE ticket = ? AND epoch = ?").get(id, t.claim_epoch) as
      | { route: string | null }
      | undefined;
    const route = on?.route ? parseRoute(on.route) : null;
    if (o.ledger) await new LocalWorkerApi(wc, id, t.claim_epoch).usage(o.ledger);
    endedRun(
      wc,
      id,
      t.claim_epoch,
      { route, role: t.role ?? "coder", tokens: 2000, effort: route?.effort ?? null },
      {
        code: 0,
        session: o.session ?? null,
        why: "",
        harnessError: "",
        stopped: null,
        lastWords: "",
        steps: [],
        usage: o.usage,
        model: o.model ?? route?.model ?? null,
        ms: o.ms ?? 600_000,
        cwd: null,
      },
    );
    finish(wc, `agent:worker-${id}`, id, t.claim_epoch, "review", { handoff: "Done." });
  }

  /** `radar lead` starts a conversation of Radar's on `route` (the first, a fallback or a switch): its note. */
  leadStarts(id: string, route: string) {
    const r = parseRoute(route);
    recordLeadStart({ db: this.db, log: this.c.log }, { id, resume: false }, { harness: r.harness, route: r, sections: [] });
  }
  /** The lead's connection stopped mid-conversation and it switches, as runLeadSessions records it. */
  leadSwitched(from: string, to: string, why: string) {
    event(this.db, "agent:lead", "lead_switched", null, { from, to, why });
  }
  /** The conductor's fold of Radar's conversations (and the ledger's catch-up), with the harnesses' files under `env`. */
  foldLead(env: NodeJS.ProcessEnv = {}) {
    return foldLead({ db: this.db, home: this.w.home, cfg: this.c.cfg }, { force: true, env: { ...process.env, ...env } });
  }

  /** The running worker on `id` asks the person something (radar ask from its run), as the CLI does. */
  ask(id: string, question: string) {
    const t = this.get(id);
    const wc = { db: this.db, home: this.w.home, cfg: this.c.cfg, log: this.c.log };
    return askFromWorker(wc, `agent:worker-${id}`, { ticket: id, question }, { ticket: id, epoch: t.claim_epoch });
  }
  /** The person answers an ask in their own words (the inbox, or radar answer). */
  answer(ask: string, text: string) {
    return answerAsk(this.db, "human:sim via ui", ask, { text });
  }

  pr(n: number, o: Partial<PrSnap> = {}): PrSnap {
    const p = snap(n, o);
    this.gh.set(p);
    return p;
  }
  sync() {
    return syncPrs(this.prc);
  }
  prTicket(n: number): string | null {
    return getPr(this.db, `acme/app#${n}`)?.ticket ?? null;
  }

  rebrief(id: string, brief: string) {
    patchTicket(this.db, "agent:lead", id, { brief });
  }
  round(n: number, brief: string) {
    return queueRound(this.db, "agent:lead", getPr(this.db, `acme/app#${n}`) as NonNullable<ReturnType<typeof getPr>>, brief);
  }
  accept(id: string, why = "agreed", brief?: string) {
    return acceptWithRound(this.db, "agent:lead", id, why, brief).ticket;
  }
  /** The lead cancels a ticket that isn't running (`radar status <id> cancelled`). */
  cancel(id: string) {
    setStatus(this.db, "agent:lead", id, "cancelled");
  }
  resume() {
    event(this.db, "human:sim", "workers_resumed", null, {});
  }

  count(kind: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = ?").get(kind) as { n: number }).n;
  }
  stepBacks(): Ticket[] {
    return (this.db.prepare("SELECT id FROM tickets WHERE stage = 'stepback' ORDER BY created_at").all() as { id: string }[]).map((r) =>
      this.get(r.id),
    );
  }
  violations(): Violation[] {
    return checkInvariants(this.db, 0, undefined, this.c.cfg);
  }

  private envBefore: Record<string, string | undefined> | null = null;
  /** Makes the harnesses count as installed, whatever the machine has: stand-ins on PATH (never run), their files in
   *  the sim's own folder. Undone when the sim closes. */
  installHarnesses() {
    if (!this.envBefore) {
      this.envBefore = { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, GROK_HOME: process.env.GROK_HOME };
      const bin = join(this.w.dir, "bin");
      mkdirSync(bin, { recursive: true });
      for (const b of ["claude", "grok"]) {
        writeFileSync(join(bin, b), "#!/bin/sh\nexit 0\n");
        chmodSync(join(bin, b), 0o755);
      }
      process.env.PATH = `${bin}:${process.env.PATH ?? ""}`;
      process.env.CLAUDE_CONFIG_DIR = join(this.w.dir, "claude-config");
      process.env.GROK_HOME = join(this.w.dir, "grok-home");
      resetLimitChecks();
    }
  }

  /** The lead's sessions, driven the way `radar lead` drives them, with its tab (Herdr) and its harness processes
   *  faked: the harnesses count as installed (`installHarnesses`). `herdr: false`: the lead runs outside Herdr, with no
   *  tab Radar can type into. */
  lead(o: { herdr?: boolean } = {}) {
    this.installHarnesses();
    const tab = new FakeLeadTab();
    const children: FakeLeadChild[] = [];
    const said: string[] = [];
    const home = this.w.home;
    const sessions = new LeadSessions(
      { home, cfg: this.c.cfg, db: this.db, log: this.c.log, actor: "human:sim" },
      {
        spawn: (argv) => {
          const child = new FakeLeadChild(argv);
          children.push(child);
          return child;
        },
        io: o.herdr === false ? null : tab,
        checkLimit: (account) =>
          checkLimit({ db: this.db, home, log: this.c.log, connectionEnv: {} }, account, nowMs())?.then((r) => r.ok) ?? null,
        say: (line) => void said.push(line),
        config: () => this.c.cfg,
        pause: async () => {},
      },
    );
    const sim = this;
    // The agent in the tab: each line that goes in reaches it through its prompt hook, and while its model works it
    // answers, its turn ending through the stop hook (both `radar hook`, as every harness wires them).
    let silent: string | null = null;
    tab.onSubmit = (text) => {
      const h = sessions.current?.harness ?? "claude";
      const hc = { home, db: this.db, log: this.c.log, env: { RADAR_ROLE: "lead" } };
      handleHook(hc, "prompt", h, JSON.stringify({ prompt: text }));
      if (sessions.current?.id !== silent) handleHook(hc, "stop", h, "{}");
    };
    return {
      sessions,
      tab,
      /** The session running now stops answering (a limit, a lost login, a hang), whatever its harness shows. */
      stopsAnswering() {
        silent = sessions.current?.id ?? null;
      },
      /** It answers again. */
      answersAgain() {
        silent = null;
      },
      children,
      said,
      /** The harness process running now. */
      get child(): FakeLeadChild {
        return children.at(-1) as FakeLeadChild;
      },
      /** One of `radar lead`'s looks at its session (every two seconds in production). */
      async step(): Promise<number | null> {
        await new Promise((r) => setImmediate(r)); // an exit settles, as it has by `radar lead`'s next look
        return sessions.step(nowMs());
      },
      /** Looks every `every` for `span`, moving the clock; stops early when the person left. */
      async run(span: string, every = "2s"): Promise<number | null> {
        const end = nowMs() + durationMs(`PT${span.toUpperCase()}`);
        while (nowMs() < end) {
          const code = await sessions.step(nowMs());
          if (code !== null) return code;
          await new Promise((r) => setImmediate(r)); // a limit check's promise settles
          sim.advance(every);
        }
        return null;
      },
      /** A line in the Claude Code conversation running now, as Claude Code writes its transcript. */
      claudeWrites(line: Record<string, unknown>) {
        const f = claudeTranscript(home.root, sessions.current?.id ?? "");
        mkdirSync(dirname(f), { recursive: true });
        appendFileSync(f, `${JSON.stringify({ timestamp: iso(nowMs()), ...line })}\n`);
      },
      /** Something typed into Grok Build's tab, as it records its prompt history. */
      grokTyped(text: string) {
        const f = grokPromptHistory(home.root);
        mkdirSync(dirname(f), { recursive: true });
        appendFileSync(f, `${JSON.stringify({ timestamp: iso(nowMs()), session_id: "grok-session-1", prompt: text, is_bash: false })}\n`);
      },
    };
  }

  close() {
    if (this.envBefore) {
      for (const [k, v] of Object.entries(this.envBefore)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      resetLimitChecks();
    }
    setClock(null);
    setSystemOffset(undefined);
    this.w.cleanup();
  }
}

/** One replayed incident: what happened in production, re-run through the real code, and what should have happened. */
export type Incident = {
  id: string;
  /** What went wrong, when, and where it was found. */
  incident: string;
  /** The simulator's starting point. */
  start: ConstructorParameters<typeof Sim>[0];
  /** Drives the sim and asserts the expected outcome; every invariant is checked after it. */
  run(sim: Sim): Promise<void> | void;
};
