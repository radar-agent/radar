// `radar hub`: where worker machines reach this one. HTTPS on every interface (hubPort), with the hub's own
// certificate, which each node pinned when it joined. Everything here is code: no model is asked anything.
//
//   POST /node/join            a join code's secret → the machine's token
//   POST /node/poll            (machine) its version, what it runs and offers → work for it, and runs to stop; waits
//                              up to 20 s. A node on another version of Radar gets no work, only why
//   POST /node/salvaged        (machine) a cut-off run's uncommitted work is on the hub, at its salvage ref
//   GET|POST /git/<repo>/…     (machine) fetch starting commits, push ticket branches (src/node/git-http.ts)
//   GET /registry/<host>/…     (machine + run token) a private registry, with the hub's credential
//                              (src/node/registry-proxy.ts)
//   POST /run/<call>           (machine + run token) the worker API for one run: start, heartbeat, output, events, usage,
//                              ended, finish, messages, cli
//
// A run's token covers one ticket at one epoch, on the machine it was handed to. Every mutating run call can carry an
// Idempotency-Key: a retry gets the first answer, so a lost response never does anything twice.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendOutput, deliver } from "../conductor/tell.ts";
import type { WorkerCtx } from "../conductor/worker.ts";
import { beat, endedRun, type RunEnd, startInfo } from "../conductor/worker-api.ts";
import { type Db, event } from "../data/db.ts";
import * as apiRequests from "../data/tables/api-requests.ts";
import * as machines from "../data/tables/machines.ts";
import * as toolCalls from "../data/tables/tool-calls.ts";
import * as workers from "../data/tables/workers.ts";
import type { Ledger } from "../harness/harness.ts";
import { parseRoute } from "../harness/routes.ts";
import { followConfig, loadConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { RADAR_CMD } from "../lib/self.ts";
import { nowMs } from "../lib/time.ts";
import { NODE_PROTOCOL, RADAR_VERSION } from "../lib/version.ts";
import { hubCert, machineOf, redeemJoin, runOf } from "../machines/trust.ts";
import { cleanVitals, recordVitals } from "../machines/vitals.ts";
import { git } from "../pool/git.ts";
import { findRepo } from "../pool/repos.ts";
import { draftPath } from "../tasks/pr-draft.ts";
import { getTicket } from "../tasks/tickets.ts";
import { recordLedger, usageTags } from "../usage/ledger.ts";
import { type LiveSnapshot, recordLive } from "../usage/live-context.ts";
import { pickUp, salvageRef, stale } from "./assign.ts";
import { type Carried, layOut, PR_PUSHES, writeCarriedDraft } from "./forward.ts";
import { serveGit } from "./git-http.ts";
import { serveRegistry } from "./registry-proxy.ts";

export type HubCtx = { db: Db; home: Home; log: Logger };

/** Commands a worker on a node may run on the hub (the same ones its hook lets it type). Everything else is refused. */
export const FORWARDED = new Set([
  "done",
  "skill",
  "note",
  "new",
  "ask",
  "show",
  "get",
  "search",
  "finding",
  "context",
  "trace",
  "ready",
  "list",
  "schema",
  "handoff",
  "rule",
  "now",
  "metrics",
  "peek",
  "events",
  "pr",
]);

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function body(req: IncomingMessage, limit = 20_000_000): Promise<Record<string, unknown>> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const p of req) {
    size += (p as Buffer).length;
    if (size > limit) throw new HttpError(413, "too large");
    parts.push(p as Buffer);
  }
  const text = Buffer.concat(parts).toString("utf8");
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}
const json = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
};

/** What a run started with (role, context size, effort), for its usage record when it ends. */
const runs = new Map<string, { role: string; tokens: number; effort: string | null; route: string }>();

export function startHub(c: HubCtx, o: { port: number; host?: string }): Promise<{ port: number; close: () => void }> {
  const { key, cert } = hubCert(c.home);
  // Settings changed while it runs apply to the next call; a config.json that doesn't load (a value it rejects, a file
  // half-written) leaves the settings in use, so no run's calls fail on it.
  const cfg = loadConfig(c.home);
  let seen = 0;
  let badConfig = "";
  const wc = (): WorkerCtx => {
    seen = followConfig(c.home, cfg, seen, (e) => {
      if (e.message === badConfig) return;
      badConfig = e.message;
      c.log.warn("config.invalid", `config.json didn't load, so the hub keeps the settings in use: ${e.message}`);
    });
    return { db: c.db, home: c.home, cfg, log: c.log };
  };
  refuseStale(c);
  const server = createServer({ key, cert }, async (req, res) => {
    const url = new URL(req.url ?? "/", "https://hub");
    const path = url.pathname;
    try {
      if (path === "/node/join" && req.method === "POST") {
        const b = await body(req, 100_000);
        const r = redeemJoin(c.db, String(b.secret ?? ""));
        c.log.info("hub.join", `${r.machine} joined`);
        return json(res, 200, r);
      }
      // Everything else is a machine's.
      const machine = machineOf(c.db, /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1]);
      if (!machine) throw new HttpError(401, "unknown machine: join it again (radar machine add <name> on the hub)");
      machines.patch(c.db, machine, { last_seen: nowMs() });

      if (path.startsWith("/registry/")) {
        await serveRegistry(c, machine, req, res, `${path}${url.search}`);
        return;
      }

      if (path.startsWith("/git/")) {
        if (!(await serveGit(c, machine, req, res, path, url.search.slice(1)))) throw new HttpError(404, "no such repo");
        return;
      }

      if (path === "/node/poll" && req.method === "POST") {
        const b = await body(req, 1_000_000);
        if (b.offers)
          machines.notePoll(
            c.db,
            machine,
            JSON.stringify(b.offers),
            (b.info as { cpus?: number })?.cpus ?? null,
            (b.info as { ram_gb?: number })?.ram_gb ?? null,
            (b.info as { gpu?: string })?.gpu ?? null,
            (b.info as { hostname?: string })?.hostname ?? null,
          );
        // Its vitals, for the Machines page: the latest only, in place (src/machines/vitals.ts).
        const vitals = cleanVitals(b.vitals);
        if (vitals) recordVitals(c.db, machine, vitals);
        const running = Array.isArray(b.running) ? (b.running as { ticket: string; epoch: number }[]) : [];
        // The guardrails are code: a node on another version would apply other rules, so it gets no work until it
        // matches (it still hears which of its runs to stop).
        const refused = versionMismatch(b);
        const was = machines.get(c.db, machine) as machines.MachineRow;
        machines.patch(c.db, machine, { version: typeof b.version === "string" ? b.version : null, refused });
        if (refused && was.refused !== refused) {
          c.log.warn("hub.refused", `${machine}: ${refused}`);
          event(c.db, `machine:${machine}`, "machine_refused", null, { machine, why: refused, version: b.version ?? null });
        } else if (!refused && was.refused) event(c.db, `machine:${machine}`, "machine_accepted", null, { machine, version: b.version });
        if (refused) return json(res, 200, { work: [], stop: stale(c.db, running), refused });
        // Long poll: answer as soon as there's work or a run to stop, else after up to 20 s.
        const until = nowMs() + Math.min(Number(b.waitMs ?? 20_000), 25_000);
        for (;;) {
          const work = pickUp(c.db, machine);
          const stop = stale(c.db, running);
          if (work.length || stop.length || nowMs() >= until || req.socket.destroyed) {
            if (work.length) c.log.info("hub.assign", `${machine} picked up ${work.map((w) => w.ticket.id).join(", ")}`);
            return json(res, 200, { work, stop });
          }
          await new Promise((r) => setTimeout(r, 1000));
        }
      }

      if (path === "/node/salvaged" && req.method === "POST") {
        // A run cut off from the hub kept its uncommitted work and pushed it to its salvage ref once it could.
        const b = await body(req, 100_000);
        const ticket = String(b.ticket ?? "");
        const epoch = Number(b.epoch);
        const had = workers.exists(c.db, { ticket, epoch, machine });
        if (!had) throw new HttpError(403, `${machine} didn't run ${ticket} at epoch ${epoch}`);
        event(c.db, `machine:${machine}`, "run_salvaged", ticket, {
          machine,
          epoch,
          ref: salvageRef(ticket, epoch),
          sha: String(b.sha ?? ""),
          why: String(b.why ?? ""),
        });
        c.log.warn("hub.salvaged", `${ticket}: uncommitted work from its run on ${machine} is at ${salvageRef(ticket, epoch)}`, {
          task: ticket,
        });
        return json(res, 200, { ok: true });
      }

      if (path.startsWith("/run/") && req.method === "POST") {
        const run = runOf(c.db, req.headers["x-radar-run"] as string | undefined);
        if (!run || run.machine !== machine) throw new HttpError(403, "this run's token isn't valid on this machine");
        const keyHeader = req.headers["idempotency-key"] as string | undefined;
        const idem = keyHeader ? `${run.ticket}:${run.epoch}:${keyHeader}` : null;
        if (idem) {
          const prior = apiRequests.get(c.db, idem);
          if (prior) return json(res, 200, prior.response);
        }
        const b = await body(req, 80_000_000); // a command from a node carries its files (src/node/forward.ts)
        const answer = await runCall(c, wc(), machine, run, path.slice(5), b);
        // A live-context update replaces the last one: nothing to replay, so nothing kept.
        if (idem && path !== "/run/live") apiRequests.remember(c.db, idem, JSON.stringify(answer), nowMs());
        return json(res, 200, answer);
      }
      throw new HttpError(404, "not found");
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status >= 500) c.log.error("hub.error", `${req.method} ${path}: ${(e as Error).message}`);
      if (!res.headersSent) json(res, status, { error: (e as Error).message });
      else res.end();
    }
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(o.port, o.host ?? "0.0.0.0", () => {
      const a = server.address();
      resolve({ port: typeof a === "object" && a ? a.port : o.port, close: () => server.close() });
    });
  });
}

/** Machines whose last poll came from another Radar version than this hub's: refused now, before their next poll says
 *  so, so nothing is placed on them in between (the conductor reads `refused`). */
function refuseStale(c: HubCtx) {
  for (const m of machines.list(c.db)) {
    if (m.kind !== "node" || !m.version || m.version === RADAR_VERSION || m.refused) continue;
    const refused = versionMismatch({ version: m.version, protocol: NODE_PROTOCOL });
    machines.patch(c.db, m.name, { refused });
    event(c.db, `machine:${m.name}`, "machine_refused", null, { machine: m.name, why: refused, version: m.version, at: "hub start" });
  }
}

/** Why a node's poll gets no work: another Radar version, or another protocol. Null when they match. */
export function versionMismatch(b: { version?: unknown; protocol?: unknown }): string | null {
  if (b.protocol !== NODE_PROTOCOL || b.version !== RADAR_VERSION)
    return `it runs Radar ${typeof b.version === "string" ? b.version : "(an older version)"}, the hub ${RADAR_VERSION}${b.protocol !== NODE_PROTOCOL ? ` (protocol ${String(b.protocol ?? 1)}, the hub's ${NODE_PROTOCOL})` : ""}: update it to the hub's version and restart radar node run`;
  return null;
}

/** One call of the worker API for a run on a node. */
async function runCall(
  c: HubCtx,
  w: WorkerCtx,
  machine: string,
  run: { ticket: string; epoch: number },
  call: string,
  b: Record<string, unknown>,
): Promise<unknown> {
  const { ticket, epoch } = run;
  const key = `${ticket}:${epoch}`;
  switch (call) {
    case "start": {
      const s = startInfo(w, ticket, epoch, {
        cwd: String(b.cwd),
        inSlot: b.inSlot === true,
        draftPath: String(b.draftPath),
        remote: true,
      });
      runs.set(key, { role: s.role, tokens: s.tokens, effort: s.effort, route: s.route });
      c.log.info("hub.run_start", `${ticket} starting on ${machine} (${s.route})`, { task: ticket });
      return s;
    }
    case "heartbeat":
      return { beat: beat(w, ticket, epoch, Number(b.ms ?? w.cfg.leaseMs)) };
    case "usage": {
      // The run's requests and tool calls, read from the transcript on the machine that ran it: tagged here.
      const l = b.ledger as Ledger | undefined;
      if (l?.session && Array.isArray(l.requests) && Array.isArray(l.tools))
        recordLedger(
          c.db,
          ticket,
          epoch,
          l,
          usageTags(c.db, ticket, epoch, {
            machine,
            ...(runs.get(key)?.role ? { role: runs.get(key)?.role } : {}),
            ...(runs.get(key)?.route ? { route: runs.get(key)?.route } : {}),
            harness: l.harness ?? null,
          }),
        );
      return { ok: true };
    }
    case "output":
      for (const l of (b.lines as string[]) ?? []) appendOutput(c.home, ticket, epoch, l);
      return { ok: true };
    case "live":
      // The agent's context as its stream says now (src/usage/live-context.ts).
      recordLive(c.db, ticket, epoch, b as Partial<LiveSnapshot>);
      return { ok: true };
    case "events": {
      for (const e of (b.events as { kind: string; payload: Record<string, unknown> }[]) ?? []) {
        if (e.kind === "tool_call") {
          // A step the node's hook saw: radar peek and the ticket page show them.
          const p = e.payload as { sig: string; what: string; kind: string; at: number };
          toolCalls.insert(c.db, { ticket, epoch, sig: p.sig, what: p.what, kind: p.kind, at: p.at });
        } else if (["secret_exposed", "stuck", "tool_denied", "service_call", "ruling_candidate"].includes(e.kind))
          event(c.db, `agent:worker-${ticket}`, e.kind, ticket, { ...e.payload, machine });
      }
      return { ok: true };
    }
    case "messages":
      return { text: deliver(c.db, ticket, epoch, "mid-run") };
    case "ended": {
      const r = runs.get(key);
      const route = r?.route ?? workers.get(c.db, { ticket, epoch })?.route ?? null;
      return endedRun(
        w,
        ticket,
        epoch,
        {
          route: route ? parseRoute(route) : null,
          role: r?.role ?? workers.get(c.db, { ticket, epoch })?.role ?? "coder",
          tokens: r?.tokens ?? 0,
          effort: (r?.effort ?? null) as never,
        },
        b.end as RunEnd,
      );
    }
    case "finish": {
      // The review gate runs for minutes and needs a checkout of the branch: a process of its own, on the hub.
      const dir = join(tmpdir(), "radar-finish");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${ticket}-${epoch}.json`);
      writeFileSync(file, JSON.stringify(b.end));
      c.log.info("hub.run_end", `${ticket}'s run on ${machine} ended: handing it on`, { task: ticket });
      const child = spawn("sh", ["-c", `${RADAR_CMD} node finish-run "$1" --epoch "$2" --end "$3"`, "radar", ticket, String(epoch), file], {
        detached: true,
        stdio: "ignore",
        env: { ...process.env, RADAR_HOME: c.home.root },
      });
      child.unref();
      runs.delete(key);
      return { ok: true };
    }
    case "cli": {
      const argv = (b.argv as string[]) ?? [];
      if (!FORWARDED.has(argv[0] ?? ""))
        return { code: 2, stdout: "", stderr: `radar ${argv[0] ?? ""} isn't available to a worker on another machine\n` };
      let laid: ReturnType<typeof layOut>;
      try {
        laid = layOut(argv, b.carried as Partial<Carried> | undefined);
      } catch (e) {
        return { code: 2, stdout: "", stderr: `radar: ${(e as Error).message}\n` };
      }
      try {
        const pr = argv[0] === "pr" ? (argv[1] ?? "") : "";
        // A hand-back from a node (the node checked its checkout and pushed its branch), or a PR it opens: its draft,
        // and the pictures the draft links to, come along.
        if ((argv[0] === "done" || pr === "create") && typeof b.draft === "string" && b.draft.trim())
          writeCarriedDraft(draftPath(c.home, ticket), b.draft, laid.media);
        const env: Record<string, string> = {
          RADAR_TICKET: ticket,
          RADAR_EPOCH: String(epoch),
          RADAR_ROLE: String(b.role ?? ""),
          RADAR_REMOTE_RUN: machine,
          ...(Array.isArray(b.files) ? { RADAR_REMOTE_FILES: JSON.stringify(b.files) } : {}),
        };
        if (PR_PUSHES.has(pr)) {
          const why = unpushedHead(c.db, ticket, b.head);
          if (why) return { code: 1, stdout: "", stderr: `radar: ${why}\n` };
          env.RADAR_PUSH_COMMIT = String(b.head);
        }
        return await runCli(c.home, argv, env, laid.cwd);
      } finally {
        laid.cleanup();
      }
    }
  }
  throw new HttpError(404, `no run call ${call}`);
}

/** Why the hub won't push `head` for a run of `ticket` on a node, or null: the node pushes the commit to the hub's copy
 *  of the ticket's branch first, so that branch must be at it. Only then is it the run's own work. */
export function unpushedHead(db: Db, ticket: string, head: unknown): string | null {
  if (typeof head !== "string" || !/^[0-9a-f]{40,64}$/.test(head))
    return "the worker machine didn't send the commit to push: run the command again";
  const t = getTicket(db, ticket);
  const repo = t?.repo ? findRepo(db, t.repo) : null;
  if (!t?.branch || !repo) return `${ticket} has no branch here to push`;
  const at = git(repo.path, ["rev-parse", "--verify", "-q", `refs/heads/${t.branch}^{commit}`]).stdout.trim();
  if (at !== head) return `the hub's ${t.branch} is at ${at.slice(0, 10) || "nothing"}, not ${head.slice(0, 10)}: run the command again`;
  return null;
}

/** Runs a radar command on the hub as the run's worker. Its identity comes from the run's token, never the request. */
function runCli(
  home: Home,
  argv: string[],
  env: Record<string, string>,
  cwd: string | null = null,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", `${RADAR_CMD} "$@"`, "radar", ...argv], {
      ...(cwd ? { cwd } : {}),
      env: { ...process.env, RADAR_HOME: home.root, RADAR_NODE_URL: "", RADAR_RUN_TOKEN: "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}
