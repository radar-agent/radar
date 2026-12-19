// `radar node`: this machine as a worker machine for a hub. All of it is code; the only model is the one the worker
// runs on its ticket.
//
//   radar node join <code>   pins the hub's certificate (its fingerprint is in the code) and trades the code for this
//                            machine's token, kept in <home>/node.json (owner-only)
//   radar node run           the daemon: it dials out to the hub, long-polls for work, runs each assignment as a worker
//                            here, and tells the hub what it has (harnesses, CPUs, memory). Reconnecting is the normal
//                            path: every poll says what's running, and the hub answers with what to stop.
//
// Runs never talk to the hub directly. The daemon listens on 127.0.0.1 (a random port, a secret path) and forwards
// each request over the pinned TLS connection with the machine's token; a run adds its own token. So git, the agent's
// `radar` commands and its hook need no certificate and never see the machine's token.
//
// A run here mirrors its ticket into this machine's own Radar home, so the checkout pool, the hook's policy and the
// stuck detector work exactly as on the hub. The checkout's repo is a bare clone of the hub's (through the daemon);
// the ticket starts from the commit the hub chose, and its branch goes back to the hub after every commit, so a node
// that dies loses only uncommitted edits.
//
// When the hub can't be reached: a run stops its agent once its lease would have lapsed (the hub has given the ticket
// back by then), and keeps its uncommitted work as a WIP commit. The daemon pushes that to the run's salvage ref on
// the hub (refs/radar/salvage/<ticket>/<epoch>) once it's back, never onto the branch, which another run may own now.
// A run whose daemon dies stops too; a daemon that starts stops any run of this home it didn't start.

import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttp, type IncomingMessage, type ServerResponse } from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { dirname, join } from "node:path";
import { type PeerCertificate, connect as tlsConnect } from "node:tls";
import { type Db, event, openDb } from "../data/db.ts";
import { lastEventSeq, shippableEvents, shippableToolCalls } from "../data/queries/node.ts";
import * as repos from "../data/tables/repos.ts";
import * as tickets from "../data/tables/tickets.ts";
import type { Discovery } from "../harness/offers.ts";
import { discover } from "../harness/registry.ts";
import { Herdr, herdrRunning } from "../herdr/client.ts";
import { HerdrLauncher } from "../herdr/launcher.ts";
import { endOrphanViewers, endViewer } from "../herdr/panes.ts";
import { parse } from "../lib/argv.ts";
import { loadConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { RADAR_CMD } from "../lib/self.ts";
import { nowMs } from "../lib/time.ts";
import { NODE_PROTOCOL, RADAR_VERSION } from "../lib/version.ts";
import type { NodeOffers } from "../machines/machines.ts";
import { carry, PR_PUSHES } from "./forward.ts";
import { unpackSkills } from "./skills.ts";

/** What this machine can run, for the hub's placement: its harnesses, and each connection's state (a server's models
 *  too, so a configuration on `pi/ollama/<model>` only comes here if that model is here). From its own discovery, which
 *  is cached for ten minutes. */
export function nodeOffers(d: Discovery): NodeOffers {
  const connections: NodeOffers["connections"] = {};
  for (const h of d.harnesses)
    for (const cn of h.connections)
      connections[cn.key] = {
        ready: cn.ready,
        why: cn.why,
        custom: cn.custom,
        ...(cn.custom ? { models: d.offers.filter((o) => o.connectionKey === cn.key).map((o) => o.model) } : {}),
      };
  return { harnesses: d.harnesses.filter((h) => h.installed).map((h) => h.name), connections };
}

import { doneRequest, LEAD_DECIDES } from "../conductor/handback.ts";
import { runAgent, type WorkerCtx } from "../conductor/worker.ts";
import type { Beat, RunEnd, StartInfo, WorkerApi } from "../conductor/worker-api.ts";
import type { Ledger } from "../harness/harness.ts";
import { safeGitEnv } from "../lib/run.ts";
import { sweepRunProcesses } from "../lib/run-processes.ts";
import { detectLocal } from "../machines/machines.ts";
import { decodeJoin, TrustError } from "../machines/trust.ts";
import { sampleVitals, type Vitals } from "../machines/vitals.ts";
import { dockerBudgetSoon } from "../pool/docker.ts";
import { git, gitMust, refExists } from "../pool/git.ts";
import { sweepLeftovers } from "../pool/leftovers.ts";
import { freeCheckouts, heldComposeProjects, lease, releaseSlot, slotOfTicket } from "../pool/pool.ts";
import type { Repo } from "../pool/repos.ts";
import { mergeSteps, sweepCompose } from "../pool/steps.ts";
import { draftPath, readDraft } from "../tasks/pr-draft.ts";
import { getTicket, type Ticket } from "../tasks/tickets.ts";
import type { LiveSnapshot } from "../usage/live-context.ts";
import type { Assignment } from "./assign.ts";
import { salvageRef, startRefName } from "./assign.ts";

export type NodeConf = { hub: string; fingerprint: string; cert: string; machine: string; token: string };
const confFile = (home: Home) => join(home.root, "node.json");

export function readConf(home: Home): NodeConf {
  const f = confFile(home);
  if (!existsSync(f))
    throw new TrustError("this machine hasn't joined a hub: radar node join <code> (the hub prints one with radar machine add <name>)");
  return JSON.parse(readFileSync(f, "utf8")) as NodeConf;
}

const toPem = (raw: Buffer) =>
  `-----BEGIN CERTIFICATE-----\n${raw
    .toString("base64")
    .match(/.{1,64}/g)
    ?.join("\n")}\n-----END CERTIFICATE-----\n`;

/** The certificate a server presents, read without trusting it (only to compare its fingerprint with the code's). */
function peerCert(url: URL): Promise<PeerCertificate> {
  return new Promise((resolve, reject) => {
    const s = tlsConnect({ host: url.hostname, port: Number(url.port || 443), rejectUnauthorized: false, timeout: 10_000 }, () => {
      const cert = s.getPeerCertificate(true);
      s.end();
      resolve(cert);
    });
    s.on("error", reject);
    s.on("timeout", () => {
      s.destroy();
      reject(new Error(`no answer from ${url.host}`));
    });
  });
}

/** An HTTPS agent that trusts the hub's certificate and nothing else. */
const pinned = (conf: Pick<NodeConf, "cert" | "fingerprint">) =>
  new Agent({
    ca: conf.cert,
    keepAlive: true,
    checkServerIdentity: (_host, cert) =>
      cert.fingerprint256 === conf.fingerprint ? undefined : new Error("the hub's certificate changed: join again with a new code"),
  });

function call(
  agent: Agent,
  base: string,
  method: string,
  path: string,
  o: { body?: unknown; token?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  const url = new URL(path, base);
  const payload = o.body === undefined ? undefined : JSON.stringify(o.body);
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method,
        agent,
        signal: o.signal,
        headers: { "content-type": "application/json", ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) },
        timeout: o.timeoutMs ?? 60_000,
      },
      (res) => {
        let text = "";
        res
          .setEncoding("utf8")
          .on("data", (d: string) => (text += d))
          .on("end", () => {
            try {
              resolve({ status: res.statusCode ?? 0, data: text ? (JSON.parse(text) as Record<string, unknown>) : {} });
            } catch {
              resolve({ status: res.statusCode ?? 0, data: { error: text.slice(0, 300) } });
            }
          });
      },
    );
    req.on("timeout", () => req.destroy(new Error("the hub didn't answer in time")));
    req.on("error", reject);
    if (payload) req.end(payload);
    else req.end();
  });
}

/** `radar node join <code>`: check the hub is the one the code names, then trade the code for this machine's token. */
export async function join_(home: Home, code: string): Promise<NodeConf> {
  const j = decodeJoin(code);
  const url = new URL(j.u);
  const cert = await peerCert(url).catch((e: Error) => {
    throw new TrustError(
      `couldn't reach the hub at ${url.host} (${e.message}). Is \`radar hub\` (or \`radar\`) running there, and is that address reachable from this machine? If the hub has several addresses (a VPN, Wi-Fi and Ethernet), set hubUrl in its config to the one this machine reaches, and make a new code. Nothing was saved.`,
    );
  });
  if (cert.fingerprint256 !== j.f)
    throw new TrustError(
      `the server at ${url.host} isn't the hub the code was made by (its certificate's fingerprint differs): check the address, or make a new code`,
    );
  const pem = toPem(cert.raw);
  const r = await call(pinned({ cert: pem, fingerprint: j.f }), j.u, "POST", "/node/join", { body: { secret: j.s } });
  if (r.status !== 200) throw new TrustError(String(r.data.error ?? `the hub refused (${r.status})`));
  const conf: NodeConf = { hub: j.u, fingerprint: j.f, cert: pem, machine: String(r.data.machine), token: String(r.data.token) };
  writeFileSync(confFile(home), JSON.stringify(conf, null, 2), { mode: 0o600 });
  chmodSync(confFile(home), 0o600);
  return conf;
}

/** The loopback door runs use: every request goes on to the hub over the pinned connection, with the machine's token. */
function startProxy(conf: NodeConf, log: Logger): Promise<{ url: string; close: () => void }> {
  const secret = randomBytes(16).toString("hex");
  const agent = pinned(conf);
  const hub = new URL(conf.hub);
  let self = "";
  const server = createHttp((req: IncomingMessage, res: ServerResponse) => {
    const prefix = `/${secret}`;
    if (!req.url?.startsWith(`${prefix}/`)) {
      res.writeHead(404).end();
      return;
    }
    const path = req.url.slice(prefix.length);
    const headers: Record<string, string> = { authorization: `Bearer ${conf.token}` };
    for (const h of [
      "content-type",
      "content-length",
      "content-encoding",
      "accept",
      "git-protocol",
      "x-radar-run",
      "idempotency-key",
      "user-agent",
    ]) {
      const v = req.headers[h];
      if (typeof v === "string") headers[h] = v;
    }
    // An install's registry request carries the run's token as npm sends credentials; the hub needs it as the run's,
    // and this door's address, to send tarball URLs back through it.
    if (path.startsWith("/registry/")) {
      const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
      if (bearer) headers["x-radar-run"] = bearer;
      headers["x-radar-door"] = self;
    }
    const up = httpsRequest({ hostname: hub.hostname, port: Number(hub.port || 443), path, method: req.method, headers, agent }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", (e) => {
      log.warn("node.proxy", `couldn't reach the hub: ${e.message}`);
      if (!res.headersSent)
        res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ error: `couldn't reach the hub: ${e.message}` }));
      else res.end();
    });
    req.pipe(up);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const a = server.address();
      const port = typeof a === "object" && a ? a.port : 0;
      self = `http://127.0.0.1:${port}/${secret}`;
      resolve({ url: self, close: () => server.close() });
    });
  });
}

const runsDir = (home: Home) => join(home.root, "node-runs");
const runFile = (home: Home, ticket: string, epoch: number, ext: string) => join(runsDir(home), `${ticket}-${epoch}.${ext}`);

/** A run this machine couldn't hand back: its uncommitted work is a WIP commit on its branch here, for the daemon to
 *  push to the hub's salvage ref once it can. */
type Salvage = { ticket: string; epoch: number; repo: string; branch: string; why: string };
export function salvageLater(home: Home, s: Salvage): void {
  mkdirSync(runsDir(home), { recursive: true, mode: 0o700 });
  writeFileSync(runFile(home, s.ticket, s.epoch, "salvage"), JSON.stringify(s), { mode: 0o600 });
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** At start-up: stop any run of this home a daemon before this one started (it died with `kill -9`, or the machine
 *  slept), give its checkout back (its uncommitted work saved as a WIP commit), and queue that work for salvage. */
export function sweepRuns(c: { home: Home; log: Logger; db: Db; cfg: WorkerCtx["cfg"] }): number {
  const dir = runsDir(c.home);
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const a = JSON.parse(readFileSync(join(dir, f), "utf8")) as Assignment;
    const pidFile = runFile(c.home, a.ticket.id, a.epoch, "pid");
    const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
    if (pid && alive(pid)) {
      try {
        process.kill(-pid, "SIGKILL"); // its process group: the run and its agent
      } catch {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
    const log = c.log.with({ task: a.ticket.id });
    if (slotOfTicket(c.db, a.ticket.id))
      releaseSlot({ db: c.db, home: c.home, log, actor: `agent:worker-${a.ticket.id}`, budget: c.cfg.budget }, a.ticket.id);
    tickets.patchWhere(c.db, { id: a.ticket.id, status: "in_progress" }, { status: "done", claimed_by: null });
    if (a.repo && a.ticket.branch)
      salvageLater(c.home, {
        ticket: a.ticket.id,
        epoch: a.epoch,
        repo: a.repo.name,
        branch: a.ticket.branch,
        why: "its daemon stopped while it ran",
      });
    for (const ext of ["json", "pid"]) rmSync(runFile(c.home, a.ticket.id, a.epoch, ext), { force: true });
    log.warn("node.swept", `${a.ticket.id} run ${a.epoch} was left running by an earlier daemon: stopped, its checkout given back`);
    n++;
  }
  return n;
}

/** Pushes each salvaged run's work to its ref on the hub, and tells the hub. Work the hub already has is dropped. */
async function pushSalvage(c: { home: Home; log: Logger }, agent: Agent, conf: NodeConf, door: string): Promise<void> {
  const dir = runsDir(c.home);
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".salvage"))) {
    const s = JSON.parse(readFileSync(join(dir, f), "utf8")) as Salvage;
    const repoPath = join(c.home.root, "repos", `${s.repo}.git`);
    const done = () => rmSync(join(dir, f), { force: true });
    const sha = git(repoPath, ["rev-parse", "--verify", "-q", `refs/heads/${s.branch}`]).stdout.trim();
    if (!sha) {
      done();
      continue;
    }
    const url = `${door}/git/${s.repo}`;
    const theirs = git(repoPath, ["ls-remote", url, `refs/heads/${s.branch}`], 60_000);
    if (!theirs.ok) continue; // the hub's still out of reach: next time
    if (theirs.stdout.startsWith(sha)) {
      done(); // every commit already reached the hub
      continue;
    }
    const r = git(repoPath, ["push", "--quiet", "--no-verify", url, `+refs/heads/${s.branch}:${salvageRef(s.ticket, s.epoch)}`], 600_000);
    if (!r.ok) {
      c.log.warn("node.salvage", `couldn't push ${s.ticket}'s salvaged work to the hub: ${r.stderr.trim()}`, { task: s.ticket });
      continue;
    }
    const told = await call(agent, conf.hub, "POST", "/node/salvaged", {
      token: conf.token,
      body: { ticket: s.ticket, epoch: s.epoch, sha, why: s.why },
    }).catch(() => null);
    if (told?.status === 200 || told?.status === 403) done();
  }
}

/** Forgets runs' logs and files older than nodeLogDays. */
export function pruneNodeLogs(home: Home, days: number, now = nowMs()): number {
  let n = 0;
  for (const dir of [join(home.logs, "workers"), runsDir(home)]) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (f.endsWith(".salvage")) continue; // work not yet home is kept until it is
      try {
        if (statSync(p).isFile() && statSync(p).mtimeMs < now - days * 86_400_000) {
          rmSync(p, { force: true });
          n++;
        }
      } catch {}
    }
  }
  return n;
}

/** `radar node run`: the daemon. Returns when `signal` aborts. */
export async function runNode(
  c: { home: Home; log: Logger; db?: Db; cfg?: WorkerCtx["cfg"] },
  o: { signal?: AbortSignal; workCommand?: (ticket: string, epoch: number) => string[]; viewer?: HerdrLauncher | null } = {},
): Promise<void> {
  const conf = readConf(c.home);
  const agent = pinned(conf);
  const cfg = c.cfg ?? loadConfig(c.home);
  const db = c.db ?? openDb(c.home.db);
  const swept = sweepRuns({ home: c.home, log: c.log, db, cfg });
  if (swept) c.log.warn("node.swept", `stopped ${swept} run(s) an earlier daemon left behind`);
  pruneNodeLogs(c.home, cfg.nodeLogDays);
  sweepCompose(heldComposeProjects(db), c.log, freeCheckouts(db));
  sweepLeftovers(db, c.log);
  let pruned = nowMs();
  let procsSwept = nowMs();
  const proxy = await startProxy(conf, c.log);
  const running = new Map<string, { ticket: string; epoch: number; child: ChildProcess }>();
  const offers = (): NodeOffers => nodeOffers(discover());
  // When Herdr is running here, each run gets a pane that follows its output; the run itself stays the daemon's. The
  // pane is recorded, and closed by the pane sweep below once its run ended and the grace passed (src/herdr/panes.ts),
  // not by a timer that would die with this daemon.
  const viewer =
    o.viewer !== undefined
      ? o.viewer
      : !o.workCommand && herdrRunning()
        ? new HerdrLauncher(new Herdr(), cfg.workspace, c.home.root, db)
        : null;
  endOrphanViewers(db, nowMs());
  let sweptAt = 0;
  const sweepViewers = async () => {
    if (!viewer || nowMs() - sweptAt < 30_000) return;
    sweptAt = nowMs();
    await viewer
      .sweep({ now: sweptAt, tabGraceMs: cfg.tabGraceMs, failedTabGraceMs: cfg.failedTabGraceMs, log: c.log })
      .catch((e: Error) => c.log.warn("node.sweep_failed", e.message));
  };
  c.log.info("node.up", `${conf.machine} (Radar ${RADAR_VERSION}) is working for ${conf.hub}`);
  let backoff = 1000;
  let refusedSaid = "";
  while (!o.signal?.aborted) {
    try {
      const r = await call(agent, conf.hub, "POST", "/node/poll", {
        token: conf.token,
        timeoutMs: 40_000,
        signal: o.signal,
        body: {
          version: RADAR_VERSION,
          protocol: NODE_PROTOCOL,
          running: [...running.values()].map(({ ticket, epoch }) => ({ ticket, epoch })),
          offers: offers(),
          info: detectLocal(),
          vitals: vitalsNow(db, c.home.root, cfg.budget),
          waitMs: 20_000,
        },
      });
      if (r.status === 401) throw new TrustError(String(r.data.error));
      if (r.status !== 200) throw new Error(String(r.data.error ?? `the hub answered ${r.status}`));
      backoff = 1000;
      const refused = typeof r.data.refused === "string" ? r.data.refused : "";
      if (refused !== refusedSaid) {
        if (refused) c.log.error("node.refused_work", `the hub gives this machine no work: ${refused}`);
        else if (refusedSaid) c.log.info("node.accepted", "the hub gives this machine work again");
        refusedSaid = refused;
      }
      if (refused) await new Promise((res) => setTimeout(res, 20_000)); // it answers at once: don't spin
      await pushSalvage(c, agent, conf, proxy.url);
      await sweepViewers();
      // This machine's Docker, checked while its runs fill it (detached; once in ten minutes: src/pool/docker.ts).
      dockerBudgetSoon({ db, home: c.home, budget: cfg.budget });
      // What runs that ended here left running (src/lib/run-processes.ts): a run this daemon isn't running is over.
      if (nowMs() - procsSwept > 5 * 60_000) {
        procsSwept = nowMs();
        const live = new Set([...running.values()].map((x) => `${x.ticket}:${x.epoch}`));
        void sweepRunProcesses((ticket, epoch) => !live.has(`${ticket}:${epoch}`))
          .then((gone) => {
            if (gone.length) c.log.info("node.leftovers", `stopped ${gone.length} process(es) that runs which ended left running`);
          })
          .catch(() => {});
      }
      if (nowMs() - pruned > 86_400_000) {
        pruneNodeLogs(c.home, cfg.nodeLogDays);
        pruned = nowMs();
      }
      for (const s of (r.data.stop as { ticket: string; epoch: number }[]) ?? []) {
        const run = running.get(`${s.ticket}:${s.epoch}`);
        if (run) {
          c.log.warn("node.stop", `${s.ticket}: its claim moved on at the hub; stopping it`, { task: s.ticket });
          stopGroup(run.child);
        }
      }
      for (const a of (r.data.work as Assignment[]) ?? []) {
        const key = `${a.ticket.id}:${a.epoch}`;
        if (running.has(key)) continue;
        const file = runFile(c.home, a.ticket.id, a.epoch, "json");
        mkdirSync(runsDir(c.home), { recursive: true, mode: 0o700 });
        writeFileSync(file, JSON.stringify(a), { mode: 0o600 });
        const logFile = join(c.home.logs, "workers", `${a.ticket.id}-${a.epoch}.node.log`);
        mkdirSync(join(logFile, ".."), { recursive: true });
        const out = openSync(logFile, "a");
        const argv = o.workCommand?.(a.ticket.id, a.epoch) ?? [
          "sh",
          "-c",
          `${RADAR_CMD} node work-run "$1" --epoch "$2"`,
          "radar",
          a.ticket.id,
          String(a.epoch),
        ];
        // Its own process group, so the run and its agent stop together; it watches this daemon and stops if it dies.
        const child = spawn(argv[0] as string, argv.slice(1), {
          stdio: ["ignore", out, out],
          detached: true,
          env: {
            ...process.env,
            RADAR_HOME: c.home.root,
            RADAR_NODE_URL: proxy.url,
            RADAR_RUN_TOKEN: a.token,
            RADAR_ASSIGNMENT: file,
            RADAR_TICKET: a.ticket.id,
            RADAR_EPOCH: String(a.epoch),
            RADAR_NODE_PID: String(process.pid),
          },
        });
        if (child.pid) writeFileSync(runFile(c.home, a.ticket.id, a.epoch, "pid"), String(child.pid), { mode: 0o600 });
        running.set(key, { ticket: a.ticket.id, epoch: a.epoch, child });
        c.log.info("node.run", `${a.ticket.id} ${a.ticket.title} (run ${a.epoch}; output in ${logFile})`, { task: a.ticket.id });
        const opening = viewer
          ? viewer
              .start({
                label: a.ticket.id,
                title: `${a.ticket.id} ${a.ticket.title}`.slice(0, 60),
                group: "workers",
                cwd: c.home.root,
                env: {},
                command: `tail -n +1 -F ${JSON.stringify(logFile)}`,
                owner: { kind: "node-viewer", ticket: a.ticket.id, epoch: a.epoch },
              })
              .catch((e: Error) => {
                c.log.warn("node.tab", `couldn't open a tab for ${a.ticket.id} in Herdr: ${e.message}`, { task: a.ticket.id });
              })
          : null;
        child.on("exit", (code) => {
          running.delete(key);
          // Its viewer may close once the grace has passed; after the pane is recorded, if it's still opening.
          // (After this daemon closed its database, the next one's start ends it: endOrphanViewers.)
          void Promise.resolve(opening).then(() => {
            try {
              endViewer(db, a.ticket.id, a.epoch, nowMs());
            } catch {}
          });
          for (const ext of ["json", "pid"]) rmSync(runFile(c.home, a.ticket.id, a.epoch, ext), { force: true });
          c.log.info("node.run_end", `${a.ticket.id} run ${a.epoch} ended (${code})`, { task: a.ticket.id });
        });
      }
    } catch (e) {
      if (o.signal?.aborted) break;
      if (e instanceof TrustError) {
        c.log.error("node.refused", e.message);
        break;
      }
      c.log.warn("node.poll", `${(e as Error).message}; trying again in ${Math.round(backoff / 1000)}s`);
      await new Promise((r) => setTimeout(r, backoff + Math.random() * 500));
      backoff = Math.min(backoff * 2, 30_000);
    }
  }
  for (const r of running.values()) stopGroup(r.child);
  proxy.close();
  if (!c.db) db.close();
}

/** This machine's vitals for the hub's Machines page (src/machines/vitals.ts); null if they can't be read, which never
 *  holds up a poll. */
function vitalsNow(db: Db, root: string, budget: WorkerCtx["cfg"]["budget"]): Vitals | null {
  try {
    return sampleVitals(db, root, budget);
  } catch {
    return null;
  }
}

/** Stops a run and its agent (its process group). */
function stopGroup(child: ChildProcess): void {
  try {
    if (child.pid) process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

/** The worker API over the daemon's loopback door. Each call retries a few times with the same idempotency key. */
export class RemoteWorkerApi implements WorkerApi {
  readonly ticket: string;
  readonly epoch: number;
  private readonly base: string;
  private readonly token: string;
  private readonly c: WorkerCtx;
  constructor(c: WorkerCtx, ticket: string, epoch: number, base: string, token: string) {
    this.c = c;
    this.ticket = ticket;
    this.epoch = epoch;
    this.base = base;
    this.token = token;
  }

  private async post<T>(callName: string, body: unknown, tries = 5): Promise<T> {
    const key = randomBytes(12).toString("hex");
    let last: Error | null = null;
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(`${this.base}/run/${callName}`, {
          method: "POST",
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(120_000),
          headers: { "content-type": "application/json", "x-radar-run": this.token, "idempotency-key": key },
        });
        const data = (await r.json()) as T & { error?: string };
        if (r.ok) return data;
        last = new Error(data.error ?? `the hub answered ${r.status}`);
        if (r.status < 500 && r.status !== 429) break;
      } catch (e) {
        last = e as Error;
      }
      this.c.log.warn(
        "node.call_retry",
        `${callName}: ${last?.message ?? "no answer"}${(last as Error & { cause?: Error })?.cause ? ` (${(last as Error & { cause?: Error }).cause?.message})` : ""}; try ${i + 1} of ${tries}`,
      );
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
    throw last ?? new Error("the hub didn't answer");
  }

  async start(o: { cwd: string; inSlot: boolean; draftPath: string }): Promise<StartInfo> {
    const s = await this.post<StartInfo>("start", o);
    // The hub's version of the role, so the policy here decides as the hub's would.
    if (s.roleFile) {
      mkdirSync(this.c.home.roles, { recursive: true });
      writeFileSync(join(this.c.home.roles, `${s.role}.md`), s.roleFile);
    }
    // Its skills, which the prompt names by the hub's paths: written here, and the prompt pointed at them.
    if (s.skills?.length) [s.system, s.prompt] = unpackSkills(this.c.home, s.skills, s.system, s.prompt) as [string, string];
    return s;
  }
  async heartbeat(ms?: number): Promise<Beat> {
    return (await this.post<{ beat: Beat }>("heartbeat", { ms }, 2)).beat;
  }
  async output(lines: string[]): Promise<void> {
    await this.post("output", { lines }, 2);
  }
  async events(evs: { kind: string; payload: Record<string, unknown> }[]): Promise<void> {
    await this.post("events", { events: evs });
  }
  async usage(l: Ledger): Promise<void> {
    await this.post("usage", { ledger: l }, 2);
  }
  async live(s: LiveSnapshot): Promise<void> {
    await this.post("live", s, 1);
  }
  async ended(e: RunEnd): Promise<{ quick: boolean; code: number }> {
    return this.post("ended", { end: e });
  }
  async finish(e: RunEnd & { quick: boolean }): Promise<void> {
    await this.post("finish", { end: e });
  }
}

/** The ticket, as this machine's own database holds it while it works on it (its pool and hook read it here). */
function mirror(db: Db, t: Ticket, epoch: number, base: string | null): void {
  const row: Record<string, unknown> = {
    ...t,
    status: "in_progress",
    claimed_by: "node",
    claim_epoch: epoch,
    lease_expires_at: nowMs() + 365 * 86_400_000,
    ...(base ? { base } : {}),
  };
  tickets.replaceMirror(db, row);
}

/** This machine's bare clone of the hub's repo (through the daemon), registered with its own pool. */
function nodeRepo(c: WorkerCtx, r: NonNullable<Assignment["repo"]>, door: string): Repo {
  const path = join(c.home.root, "repos", `${r.name}.git`);
  const url = `${door}/git/${r.name}`;
  if (!existsSync(path)) {
    mkdirSync(join(path, ".."), { recursive: true });
    gitMust(c.home.root, ["clone", "--quiet", "--bare", url, path], 1_800_000);
  }
  gitMust(path, ["remote", "set-url", "origin", url]); // the daemon's door changes each time it starts
  // A `git fetch` here brings the hub's copies of the forge's branches as origin/*, so a rebase onto origin/<base> is
  // onto the forge's base as the hub last read it (refreshed as a node fetches: src/node/git-http.ts), never the hub's
  // own local branch of that name.
  gitMust(path, ["config", "--replace-all", "remote.origin.fetch", `+refs/remotes/${r.fetch_remote || "origin"}/*:refs/remotes/origin/*`]);
  // Commits made here carry the identity your clone on the hub resolves to (its includeIf rules can't match here).
  for (const [k, v] of [
    ["user.name", r.identity?.name],
    ["user.email", r.identity?.email],
  ] as const)
    if (v) gitMust(path, ["config", k, v]);
  const now = nowMs();
  // Its checkouts here: as many as the hub sets for this machine (radar machine set <name> --pool <repo>=N), else 8.
  const pool = r.machinePool ?? 8;
  // Its checkout steps: the repo's, with this machine's own on top (radar machine set <name> --step <repo>.<step>=…).
  const steps = mergeSteps(r.steps ?? {}, r.machineSteps);
  repos.upsertNodeRepo(c.db, {
    name: r.name,
    path,
    pool_size: pool,
    base: r.base,
    install: r.install ? JSON.stringify(r.install) : null,
    lockfiles: JSON.stringify(r.lockfiles),
    branch_prefix: r.branch_prefix,
    risk: r.risk,
    land: r.land,
    created_at: now,
    steps: JSON.stringify(steps),
  });
  return {
    ...r,
    steps,
    path,
    pool_size: pool,
    fetch: false,
    fetch_remote: "origin",
    push_remote: null,
    push_on: "never",
    created_at: now,
    updated_at: null,
  } as Repo;
}

/** `radar node work-run <id> --epoch N`: one assignment, run here (the daemon starts it). */
export async function workRun(c: WorkerCtx, id: string, epoch: number): Promise<number> {
  const a = JSON.parse(readFileSync(String(process.env.RADAR_ASSIGNMENT), "utf8")) as Assignment;
  const door = String(process.env.RADAR_NODE_URL);
  const api = new RemoteWorkerApi(c, id, epoch, door, String(process.env.RADAR_RUN_TOKEN));
  const log = c.log.with({ task: id });
  // The ticket starts from the commit the hub chose, as a branch of its own here (nothing else here is touched).
  const startBranch = `radar-start/${id}`;
  mirror(c.db, a.ticket, epoch, a.repo ? startBranch : null);
  let repo: Repo | null = null;
  if (a.repo && a.ticket.branch) {
    repo = nodeRepo(c, a.repo, door);
    gitMust(repo.path, ["fetch", "--quiet", "origin", `+${startRefName(id)}:refs/heads/${startBranch}`], 1_800_000);
    // Earlier work on the branch (a round, a run that ended early) is on the hub: start from it.
    const busy = git(repo.path, ["worktree", "list", "--porcelain"]).stdout.includes(`branch refs/heads/${a.ticket.branch}\n`);
    if (!busy) git(repo.path, ["fetch", "--quiet", "origin", `+refs/heads/${a.ticket.branch}:refs/heads/${a.ticket.branch}`], 600_000);
  }
  const slot = repo ? lease({ db: c.db, home: c.home, log, actor: `agent:worker-${id}`, budget: c.cfg.budget }, id, { deps: false }) : null;

  // Steps and events the hook records here go to the hub, so radar peek and the ticket page see them.
  let lastCall = 0;
  let lastEvent = lastEventSeq(c.db);
  let shipping: Promise<void> | null = null;
  const ship = () => (shipping ??= shipOnce().finally(() => (shipping = null)));
  const shipOnce = async () => {
    const calls = shippableToolCalls(c.db, id, epoch, lastCall);
    const evs = shippableEvents(c.db, id, lastEvent);
    if (!calls.length && !evs.length) return;
    await api.events([
      ...calls.map((x) => ({ kind: "tool_call", payload: { sig: x.sig, what: x.what, kind: x.kind, at: x.at } })),
      ...evs.map((e) => ({ kind: e.kind, payload: JSON.parse(e.payload) as Record<string, unknown> })),
    ]);
    lastCall = calls.at(-1)?.seq ?? lastCall;
    lastEvent = evs.at(-1)?.seq ?? lastEvent;
  };
  const shipper = setInterval(() => void ship().catch(() => {}), 3000);
  // Each commit goes to the hub within seconds, so a machine that dies mid-run loses only uncommitted edits.
  const branch = a.ticket.branch;
  const pusher = repo && branch ? commitPusher(repo.path, branch, log) : null;
  const daemon = Number(process.env.RADAR_NODE_PID ?? 0);
  try {
    return await runAgent(
      c,
      api,
      { slot, draftPath: draftPath(c.home, id), remote: true, spendLimit: a.spendLimit ?? null },
      {
        check: () => (daemon && !alive(daemon) ? "this machine's daemon (radar node run) stopped, so nothing reaches the hub" : null),
        beforeFinish: async () => {
          pusher?.stop();
          await ship().catch(() => {});
          if (repo && branch) {
            // Uncommitted work is saved as a WIP commit, the checkout goes back to the pool, and the branch goes home.
            // When the hub can't be reached, the daemon carries the work to the run's salvage ref once it can.
            releaseSlot({ db: c.db, home: c.home, log, actor: `agent:worker-${id}`, budget: c.cfg.budget }, id);
            log.info("node.carry", `carrying ${branch} home to the hub`);
            if (!pushBranch(repo.path, branch, log))
              salvageLater(c.home, { ticket: id, epoch, repo: repo.name, branch, why: "it couldn't reach the hub when it ended" });
          }
        },
      },
    );
  } finally {
    pusher?.stop();
    clearInterval(shipper);
    if (slotOfTicket(c.db, id)) releaseSlot({ db: c.db, home: c.home, log, actor: `agent:worker-${id}`, budget: c.cfg.budget }, id);
    tickets.patch(c.db, id, { status: "done", claimed_by: null });
    if (repo) git(repo.path, ["branch", "-D", startBranch]);
    event(c.db, "node", "run_ended", id, { epoch });
  }
}

/** Pushes the branch to the hub whenever its head moves (checked every 10 seconds, one push at a time, never blocking
 *  the agent). */
function commitPusher(repoPath: string, branch: string, log: Logger): { stop: () => void } {
  let pushed = "";
  let busy = false;
  const tick = () => {
    if (busy) return;
    const head = git(repoPath, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`]).stdout.trim();
    if (!head || head === pushed) return;
    busy = true;
    const p = spawn("git", ["push", "--quiet", "--no-verify", "origin", `+refs/heads/${branch}:refs/heads/${branch}`], {
      cwd: repoPath,
      env: safeGitEnv(process.env),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let err = "";
    p.stderr?.setEncoding("utf8").on("data", (d: string) => (err += d));
    p.on("close", (code) => {
      busy = false;
      if (code === 0) pushed = head;
      else log.warn("node.push", `couldn't push ${branch} to the hub yet (${err.trim().split("\n").at(-1) ?? code}); trying again`);
    });
    p.on("error", () => (busy = false));
  };
  const timer = setInterval(tick, 10_000);
  return { stop: () => clearInterval(timer) };
}

function pushBranch(repoPath: string, branch: string, log: Logger): boolean {
  if (!refExists(repoPath, `refs/heads/${branch}`)) return false;
  // To the hub is transport, not publishing: the repo's own hooks never run here (they run on the push to the forge,
  // from a checkout of the branch on the hub). An install here may have written them into this clone.
  const r = git(repoPath, ["push", "--quiet", "--no-verify", "origin", `+refs/heads/${branch}:refs/heads/${branch}`], 600_000);
  if (!r.ok) log.warn("node.push", `couldn't push ${branch} to the hub: ${r.stderr.trim()}`);
  return r.ok;
}

/** A worker's `radar …` on this machine: the commands that change Radar's records run on the hub, as this run. `done`
 *  checks the checkout here first, pushes the branch home, and sends the PR draft and the files it touched. A `radar pr`
 *  push first carries this checkout's commit to the hub's copy of the branch, and names it: the hub pushes it to the
 *  forge. Files the command names and the pictures its text links to go along (src/node/forward.ts). */
export async function forwardCli(argv: string[], c: WorkerCtx | null): Promise<number> {
  const id = process.env.RADAR_TICKET ?? "";
  const body: Record<string, unknown> = { argv, role: process.env.RADAR_ROLE ?? "" };
  let draft: string | undefined;
  if (argv[0] === "done" && c && argv[1] === id) {
    const t = getTicket(c.db, id);
    const slot = slotOfTicket(c.db, id);
    if (t?.branch && slot) {
      const g = (...args: string[]) => git(slot.path, args);
      const base = `refs/heads/radar-start/${id}`;
      // As `radar done` reads it (doneRequest): a code hand-back goes to review unless --status says otherwise, and the
      // lead decides an already-done or a proposal before anything is checked.
      const req = doneRequest(c.db, parse(argv.slice(1)));
      const wantsReview = !("why" in req) && req.to === "review" && !(req.outcome && LEAD_DECIDES.includes(req.outcome));
      if (wantsReview && g("status", "--porcelain", "--untracked-files=normal").stdout.trim()) {
        process.stderr.write(
          "radar: not ready to hand back: there are uncommitted changes: commit what belongs in the change, and remove the rest\n",
        );
        return 2;
      }
      const mine = g("log", "--format=%h %s%n%b", `${base}..refs/heads/${t.branch}`).stdout;
      if (wantsReview && /^Radar-WIP: true$/m.test(mine)) {
        process.stderr.write("radar: not ready to hand back: the branch has Radar's WIP commits: fold them into real commits\n");
        return 2;
      }
      const prDraft = readDraft(c.home, id);
      const lands = (t as Ticket & { land?: string }).land === "local";
      if (wantsReview && mine.trim() && !prDraft && !lands) {
        process.stderr.write(
          `radar: not ready to hand back: there are commits but no pull request draft: write it at ${draftPath(c.home, id)} (first line "# <title>")\n`,
        );
        return 2;
      }
      if (prDraft) draft = readFileSync(draftPath(c.home, id), "utf8");
      body.files = g("diff", "--name-only", `${base}...refs/heads/${t.branch}`).stdout.split("\n").filter(Boolean);
      const repoPath = repos.pathOf(c.db, t.repo);
      if (repoPath && !pushBranch(repoPath, t.branch, c.log)) {
        process.stderr.write("radar: couldn't carry the branch back to the hub; try again in a moment\n");
        return 1;
      }
    }
  }
  const verb = argv[0] === "pr" ? (argv[1] ?? "") : "";
  if (PR_PUSHES.has(verb) && c) {
    const t = getTicket(c.db, id);
    const slot = slotOfTicket(c.db, id);
    if (t?.branch && slot) {
      const head = git(slot.path, ["rev-parse", "--verify", "-q", "HEAD"]).stdout.trim();
      const p = head ? git(slot.path, ["push", "--quiet", "--no-verify", "origin", `+${head}:refs/heads/${t.branch}`], 600_000) : null;
      if (!p?.ok) {
        process.stderr.write(
          `radar: couldn't carry this checkout's commit to the hub${p ? `: ${p.stderr.trim()}` : ""}; try again in a moment\n`,
        );
        return 1;
      }
      body.head = head;
    }
    if (verb === "create" && argv.includes("--from-draft") && existsSync(draftPath(c.home, id)))
      draft = readFileSync(draftPath(c.home, id), "utf8");
  }
  try {
    const packed = carry(argv, process.cwd(), draft !== undefined && c ? { text: draft, dir: dirname(draftPath(c.home, id)) } : undefined);
    body.argv = packed.argv;
    body.carried = packed.carried;
    if (packed.draft !== undefined) body.draft = packed.draft;
  } catch (e) {
    process.stderr.write(`radar: ${(e as Error).message}\n`);
    return 2;
  }
  const r = await fetch(`${process.env.RADAR_NODE_URL}/run/cli`, {
    method: "POST",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(600_000),
    headers: {
      "content-type": "application/json",
      "x-radar-run": String(process.env.RADAR_RUN_TOKEN),
      "idempotency-key": randomBytes(12).toString("hex"),
    },
  });
  const data = (await r.json()) as { code?: number; stdout?: string; stderr?: string; error?: string };
  if (!r.ok) {
    process.stderr.write(`radar: the hub refused: ${data.error ?? r.status}\n`);
    return 1;
  }
  process.stdout.write(data.stdout ?? "");
  process.stderr.write(data.stderr ?? "");
  return data.code ?? 0;
}
