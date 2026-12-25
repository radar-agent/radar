// What's true right now, built by code from the records, for the roles that talk with the person (and for
// `radar now`, so they can refresh it mid-conversation). Everything here is something an agent would otherwise have
// to discover with shell commands, and get wrong: whether the conductor is running (so todo means "starts now"),
// what's running where, what starts next, and what's misconfigured.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../data/db.ts";
import { countParked } from "../data/queries/context.ts";
import { answeredSince, doneSince, failedInstalls, failedSince, lastJobRun, openLeaks, sickCheckouts } from "../data/queries/situation.ts";
import * as asksTable from "../data/tables/asks.ts";
import * as deltas from "../data/tables/deltas.ts";
import * as rules from "../data/tables/rules.ts";
import * as tickets from "../data/tables/tickets.ts";
import * as workersTable from "../data/tables/workers.ts";
import { type Hold, heldNow, routeHold, scopeText } from "../harness/holds.ts";
import { routeForWork } from "../harness/pick.ts";
import { installed } from "../harness/registry.ts";
import { accountOf, parseRoute, routeText } from "../harness/routes.ts";
import { listAsks } from "../inbox/asks.ts";
import type { Config, HarnessName } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { budgetProblem } from "../lib/hygiene.ts";
import { ago, local, nowMs } from "../lib/time.ts";
import { listMachines, type Machine, workerCaps } from "../machines/machines.ts";
import { listCommitments } from "../memory/commitments.ts";
import { oftenDeparted } from "../memory/departures.ts";
import { commandVersion, prerequisites } from "../onboarding/onboarding.ts";
import { capacity, slotOfTicket, slotsOf } from "../pool/pool.ts";
import { credentialProblems } from "../pool/registries.ts";
import { listRepos } from "../pool/repos.ts";
import { prFollowThrough } from "../prs/closeout.ts";
import { listPrs, PR_STAGES, prStage, prStatus, STAGE_WORDS, shepherdOffNote } from "../prs/prs.ts";
import { briefLesson } from "../review/learn.ts";
import { listRoleInfo, originTag, withMakers } from "../roles/edit.ts";
import { autonomyLine, autonomyOf, holdOf, holdText } from "../tasks/autonomy.ts";
import { streamStates } from "../tasks/drive.ts";
import { roleShown } from "../tasks/stage-roles.ts";
import { STAGE } from "../tasks/stages.ts";
import { listStreams, streamCounts, streamOf } from "../tasks/streams.ts";
import { listTickets, readyTickets, staleClaims, type Ticket } from "../tasks/tickets.ts";
import { BRIEFING, SETUP_PROBLEMS, TICKET_NOTES } from "./briefing.ts";
import { capabilityBrief } from "./capabilities.ts";

type Brief = Pick<Ticket, "id" | "title" | "priority">;

// ------------------------------------------------------------------------------------------------- heartbeat
const beatPath = (home: Home) => join(home.root, "conductor.json");
type Beat = { pid: number; startedAt: number; at: number };

/** The conductor calls this every tick, so anyone can tell whether it's running without looking for processes
 * (it runs inside Herdr, where `pgrep` from another tab can miss it). */
/** A role's origin as the lead reads it: what's "yours" in a list the person reads is the person's here, and what
 *  Radar made, the lead's own. */
const leadsWords = (tag: string) =>
  tag
    .replace(/^yours\b/, "the person's")
    .replace("made by Radar", "made by you")
    .replace("a plugin Radar made", "a plugin you made")
    .replace("a plugin you added", "a plugin the person added");

export function writeHeartbeat(home: Home, startedAt: number): void {
  writeFileSync(beatPath(home), JSON.stringify({ pid: process.pid, startedAt, at: nowMs() } satisfies Beat));
}
export function clearHeartbeat(home: Home): void {
  try {
    const b = JSON.parse(readFileSync(beatPath(home), "utf8")) as Beat;
    if (b.pid === process.pid) rmSync(beatPath(home), { force: true });
  } catch {}
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

export type ConductorState = { running: boolean; pid?: number; since?: number; lastTick?: number };

/** Whether a process table line's command is a conductor: by the title it gives itself (src/cli/context.ts), or its
 *  command line while it starts. */
export const isConductor = (command: string): boolean =>
  /^radar-conductor\s*$|\bradar(\.js|\.ts)?\s+conductor\b(?!\s+--once)/.test(command);

/** A `radar conductor` for this home in the process table, for when its heartbeat is missing or old (a pass that takes
 * minutes writes none). The conductor runs in a tab opened in the home, so its working directory says which home it
 * serves. */
function conductorProcess(home: Home): number | null {
  const r = spawnSync("ps", ["-Ao", "pid=,command="], { encoding: "utf8", timeout: 5_000 });
  const root = realpathOr(home.root);
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m || Number(m[1]) === process.pid || !isConductor(m[2] ?? "")) continue;
    const cwd = spawnSync("lsof", ["-a", "-p", m[1] as string, "-d", "cwd", "-Fn"], { encoding: "utf8", timeout: 5_000 }).stdout ?? "";
    const dir = /^n(.+)$/m.exec(cwd)?.[1];
    if (dir && realpathOr(dir) === root) return Number(m[1]);
  }
  return null;
}
const realpathOr = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

export function conductorState(home: Home, cfg: Pick<Config, "tickMs">): ConductorState {
  let beat: Beat | null = null;
  try {
    beat = JSON.parse(readFileSync(beatPath(home), "utf8")) as Beat;
  } catch {}
  const beating = (b: Beat) => ({ running: true, pid: b.pid, since: b.startedAt, lastTick: b.at });
  if (beat && nowMs() - beat.at < Math.max(60_000, cfg.tickMs * 6) && alive(beat.pid)) return beating(beat);
  const pid = conductorProcess(home);
  if (!pid) return { running: false };
  return beat?.pid === pid ? beating(beat) : { running: true, pid };
}

// ------------------------------------------------------------------------------------------------- pieces
/** The connections the person's routes name, and Claude's subscription (the default). */
const knownAccounts = (cfg: Config): string[] => [
  "claude/subscription",
  ...Object.values(cfg.routes ?? {})
    .flat()
    .map((r) => accountOf(parseRoute(r))),
];

/** A held connection (or one model of it), in words for the lead: what stopped it, until when, and that it's the agent,
 *  not the tickets. */
function holdLine(h: { account: string } & Hold): string {
  const on = scopeText(h);
  const what =
    h.kind === "limit"
      ? `${on} hit ${h.model ? "its own usage limit (the connection's other models still run)" : "a usage limit"} (${h.why}): nothing starts on it until ${local(h.until)}${h.resets && h.resets > h.until ? `, when one worker tries it again (the limit says it resets at ${local(h.resets)})` : ""}`
      : h.kind === "login"
        ? `${h.account} isn't logged in (${h.why}): the person is asked in their inbox to log in, and their answer starts work on it again; meanwhile nothing starts on it until ${local(h.until)}, then one worker tries (the wait doubling each time it's still logged out). Don't start the logged-out agent yourself to check`
        : `the last few agents on ${h.account} died within seconds having spent nothing (${h.why}): nothing starts on it until ${local(h.until)}`;
  return `${what}. That's the agent, not the tickets: don't requeue or rewrite them for it. Roles with another configuration fall through to it (the Models line says what each starts on now; \`radar models route <role>\` shows one); \`radar resume ${on}\` if the person says it's back`;
}

const short = (s: string, n = 70) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** A ticket in a line, with what modules note about it (TICKET_NOTES) in brackets. */
const tk = (db: Db, t: Pick<Ticket, "id" | "title" | "priority">) => {
  const notes = TICKET_NOTES.list().flatMap((f) => {
    try {
      return f(db, t.id) ?? [];
    } catch {
      return [];
    }
  });
  return `${t.id} P${t.priority} "${short(t.title)}"${notes.length ? ` [${notes.join("; ")}]` : ""}`;
};

/** Problems with the setup that will bite: missing tools, repos that can't install, stale claims, the disk. */
export function setupProblems(db: Db, home: Home, cfg: Config): string[] {
  const out: string[] = [];
  for (const c of prerequisites(cfg)) if (!c.ok) out.push(`${c.what}${c.fix ? ` (fix: ${c.fix})` : ""}`);
  if (!commandVersion("gh"))
    out.push("the GitHub CLI (gh) isn't installed: agents can't read pull requests, reviews or CI (fix: brew install gh && gh auth login)");
  for (const r of listRepos(db)) {
    const locks = r.lockfiles.filter((f) => existsSync(join(r.path, f)));
    if (!r.install?.length && locks.length)
      out.push(
        `repo ${r.name} has ${locks.join(", ")} but no install command, so its checkouts have no dependencies (fix: radar repo set ${r.name} --install "<command>")`,
      );
    if (!existsSync(r.path))
      out.push(`repo ${r.name}: ${r.path} doesn't exist any more (radar repo set ${r.name} --path … or radar repo remove ${r.name})`);
    out.push(...credentialProblems(home, cfg, r, db));
    const failed = failedInstalls(db, r.name);
    for (const f of failed.slice(0, 2))
      out.push(
        `repo ${r.name}: the dependency install in slot-${f.idx} failed ${ago(f.deps_error_at)} ago, so its workers run without dependencies: ${short(f.deps_error, 300)}`,
      );
    const broken = slotsOf(db, r.name).filter((s) => s.state === "broken");
    if (broken.length) out.push(`repo ${r.name}: ${broken.length} broken checkout(s) (radar doctor, then radar pool repair ${r.name} <n>)`);
  }
  if (cfg.prWatch === "watch" && listRepos(db).length) {
    const poll = lastJobRun(db, "pr-poll");
    if (poll?.status === "error") out.push(`Radar can't read pull requests from GitHub: ${poll.note} (is \`gh auth status\` logged in?)`);
  }
  const stale = staleClaims(db);
  if (stale.length)
    out.push(
      `${stale.length} claim(s) whose worker stopped (${stale.map((t) => t.id).join(", ")}); the conductor reaps them, saving their work as WIP commits`,
    );
  for (const f of SETUP_PROBLEMS.list()) out.push(...f({ db, home, cfg }));
  for (const h of heldNow(db, nowMs(), knownAccounts(cfg))) out.push(holdLine(h));
  for (const d of oftenDeparted(db, nowMs() - 30 * 86_400_000))
    out.push(
      `rule ${d.rule} ("${d.statement.slice(0, 70)}") was broken on purpose ${d.n} times in 30 days: it may need rewording or an exception (radar events, then ask the person)`,
    );
  // A secret an agent saw stays a problem until it's replaced (set again after the exposure) or the person deletes it.
  const leaks = openLeaks(db);
  for (const l of leaks)
    out.push(
      `${l.name} showed up in ${l.ticket ?? "an agent"}'s output ${ago(l.at)} ago, so it's in that agent's transcript: make a new one where it was issued, then radar secret set ${l.name}`,
    );
  const disk = budgetProblem(home.pool, cfg.budget);
  if (disk) out.push(`disk: ${disk}; the pool won't make new checkouts until there's room`);
  return out;
}

/** How many workers can run at once, and where: the top-level cap (maxWorkers) holds only this machine, and each worker
 *  machine has its own on top, so the briefing names both, and the machines that get no work. */
export function capsLine(machines: Machine[], maxWorkers: number): string {
  const caps = workerCaps(machines, maxWorkers);
  const on = caps.filter((x) => x.cap > 0);
  const total = on.reduce((n, x) => n + x.cap, 0);
  const where = on.map((x) => `${x.cap} ${x.local ? "on this machine" : `on ${x.name}`}`);
  const off = caps.filter((x) => x.off).map((x) => x.off as string);
  const head =
    on.length > 1
      ? `up to ${total} workers at once (${where.join(", ")})`
      : `up to ${total} workers at once${on[0] && !on[0].local ? ` (${where[0]})` : ""}`;
  return `${head}${off.length ? `; ${off.join("; ")}` : ""}`;
}

/** The "right now" briefing. `since`: when the person last talked with Radar, for a "since then" line. */
export function situation(
  c: { db: Db; home: Home; cfg: Config; available?: (h: HarnessName) => boolean },
  o: { since?: number | null } = {},
): string {
  const { db, home, cfg } = c;
  const count = (status: tickets.TicketRow["status"]) => tickets.count(db, { status });
  const lines: string[] = [`## Right now (as of ${local(nowMs())}; refresh with \`radar now\`)`];

  // The conductor: whether filing into todo starts work.
  const cs = conductorState(home, cfg);
  lines.push(
    cs.running
      ? `- The conductor is running (${cs.since ? `up ${ago(cs.since)}, ` : ""}pid ${cs.pid}). Anything in todo whose blockers are done starts within seconds, ${capsLine(listMachines(db), cfg.maxWorkers)}, and one per free checkout. Filing into todo is starting work; use --backlog for anything that should wait.`
      : "- The conductor isn't running, so nothing starts on its own: todo is a queue until it's back (its tab in the workspace, or `radar conductor`).",
  );

  // Who's working.
  const running = listTickets(db, { status: ["in_progress"] }).filter((t) => t.claimed_by);
  if (running.length) {
    lines.push(`- Working now (${running.length}):`);
    for (const t of running.slice(0, 8)) {
      const slot = slotOfTicket(db, t.id);
      const machine = workersTable.get(db, { ticket: t.id, epoch: t.claim_epoch })?.machine;
      const where =
        machine && machine !== "local"
          ? `on the worker machine ${machine}${t.branch ? `, branch ${t.branch}` : ""}`
          : slot
            ? `${t.repo} slot-${slot.idx}, branch ${t.branch ?? "?"}`
            : "no checkout";
      const lease = t.lease_expires_at && t.lease_expires_at < nowMs() ? ", lease expired: the worker stopped" : "";
      const ran = workersTable.get(db, { ticket: t.id, epoch: t.claim_epoch })?.role ?? roleShown(db, t);
      lines.push(`  - ${tk(db, t)}: ${ran}, ${where}, for ${ago(t.updated_at)}${lease}`);
    }
  } else lines.push("- Nothing is being worked on.");
  // Machines that couldn't ready a repo's checkouts (src/machines/health.ts): ruled out for it until their retry.
  const sick = sickCheckouts(db, nowMs());
  if (sick.length)
    lines.push(
      `- Checkouts that wouldn't get ready: ${sick
        .slice(0, 5)
        .map((h) => `${h.repo}'s ${h.step} step on ${h.machine} (no ${h.repo} work there until ${local(h.retry_at, "time")})`)
        .join("; ")}. \`radar machine recheck <machine>\` tries again now.`,
    );

  // What starts next.
  // Ready tickets in a held stream (General included) wait for the hold, not a worker; follow-through on an open PR
  // waits only for a hold with --all.
  const allStreams = listStreams(db);
  const isHeld = (t: Ticket) => {
    const n = streamOf(db, t, allStreams).stream;
    const h = holdOf(cfg, n ? (allStreams.find((s) => s.name === n) ?? null) : null);
    return h.held_since !== null && (h.held_all || prFollowThrough(db, t) === null);
  };
  const readyAll = readyTickets(db);
  const ready = readyAll.filter((t) => !isHeld(t));
  const waitHold = readyAll.length - ready.length;
  const todo = count("todo");
  if (todo) {
    lines.push(
      `- Queued: ${todo} in todo; ${ready.length} ready now, ${waitHold ? `${waitHold} waiting on a hold, ` : ""}${todo - readyAll.length} waiting on blockers or a retry.${
        ready.length
          ? ` Next to start: ${ready
              .slice(0, 4)
              .map((t) => tk(db, t))
              .join("; ")}.`
          : ""
      }`,
    );
    const full = listRepos(db)
      .filter((r) => ready.some((t) => t.repo === r.name) && capacity(db, r.name) <= 0)
      .map((r) => r.name);
    if (full.length) lines.push(`  Every checkout of ${full.join(", ")} is in use, so its ready tickets wait for one to free up.`);
  }
  lines.push(
    `- Also: ${count("review")} in review, ${count("backlog")} in backlog (parked; never start on their own), ${count("done")} done.`,
  );

  // The person.
  const asks = asksTable.count(db, { status: "open", for_whom: "person" });
  const parked = countParked(db);
  const proposed = rules.count(db, { status: "proposed" });
  const flags = deltas.count(db, { status: "proposed" });
  const candidates = rules.count(db, { status: "candidate" });
  const accepted = rules.count(db, { status: "accepted" });
  const yours = listTickets(db, { status: ["review", "backlog"] }).filter(
    (x) => x.assignee === "lead" && (x.status === "review" || x.last_error),
  );
  const theirs = (s: string) => listTickets(db, { status: [s as never] }).filter((x) => x.assignee !== "lead").length;
  lines.push(
    `- Waiting on the person (radar inbox): ${asks} decision(s), ${theirs("review")} review(s), ${parked - yours.filter((x) => x.status === "backlog").length} parked after failing, ${proposed} rule(s) to accept, ${flags} flag(s) from the sleep pass.`,
  );
  // Workers' asks wait on the lead first (src/inbox/asks.ts), so they're listed every time. Each goes on to the person
  // by itself once it has waited askLeadMs.
  const leadAsks = listAsks(db, { status: "open", for: "lead" });
  if (leadAsks.length) {
    const mins = (a: { created_at: number }) => Math.max(0, Math.round((nowMs() - a.created_at) / 60_000));
    lines.push(
      `- Workers' questions waiting on you: ${leadAsks.length}:${leadAsks
        .slice(0, 8)
        .map((a) => `\n  - ${a.id}${a.ticket ? ` (${a.ticket})` : ""}, ${mins(a)} min: ${a.question.slice(0, 140)}`)
        .join(
          "",
        )}${leadAsks.length > 8 ? "\n  - …" : ""}\n  Answer each you can (\`radar answer <ask> "…"\`), or pass it on with what you know (\`radar ask escalate <ask> --why "…"\`); one left goes to the person after ${Math.round(cfg.askLeadMs / 60_000)} min.`,
    );
  }
  if (yours.length) {
    const age = (x: Ticket) => Math.floor((nowMs() - x.updated_at) / 86_400_000);
    lines.push(
      `- Yours to move (assigned to you, kept off the person's inbox): ${yours.length}: ${yours
        .slice(0, 8)
        .map((x) => `${x.id} (${x.status}${age(x) ? `, ${age(x)}d` : ""})`)
        .join(
          ", ",
        )}${yours.length > 8 ? ", …" : ""}. Land, requeue, cancel or close each; hand one to the person with \`radar patch ticket <id> --assignee null\` when it needs them.`,
    );
  }
  // Workers' proposals (a brief that should change, work that's already done, a step-back's recommendation) wait on
  // the lead's decision: listed every time, with their age, since a news line alone is easy to miss.
  const toDecide = listTickets(db, { status: ["review"] }).filter((x) => x.outcome === "propose" || x.outcome === "already-done");
  if (toDecide.length) {
    const hrs = (x: Ticket) => Math.max(0, Math.round((nowMs() - x.updated_at) / 3_600_000));
    lines.push(
      `- Proposals waiting on your decision: ${toDecide.length}:${toDecide
        .slice(0, 8)
        .map(
          (x) =>
            `\n  - ${x.id}${x.stage === STAGE.stepback ? " (step-back)" : ""}, ${hrs(x)}h, ${x.outcome === "already-done" ? "says it's already done" : "proposes a change"}: "${x.title.slice(0, 70)}"`,
        )
        .join(
          "",
        )}${toDecide.length > 8 ? "\n  - …" : ""}\n  Check each against the code, then \`radar proposal accept|reject <id> --why "…"\`.`,
    );
  }
  // Review step-backs park their target (no last_error, so not "parked after failing"); deciding one requeues it.
  const behind = listTickets(db, { status: ["backlog"] }).flatMap((x) => {
    const s = /step-back (\S+)/.exec(x.backlog_why ?? "")?.[1];
    return s ? [{ x, s }] : [];
  });
  if (behind.length)
    lines.push(
      `- Parked behind a review step-back: ${behind.length}: ${behind
        .slice(0, 8)
        .map(({ x, s }) => `${x.id} "${x.title.slice(0, 50)}" waits on ${s}`)
        .join(
          "; ",
        )}${behind.length > 8 ? "; …" : ""}. Each goes back on the queue once its step-back is decided (accepted, rejected, or closed).`,
    );
  const followups = listTickets(db, { status: ["backlog"] }).filter((x) => x.labels.includes("proposed"));
  if (followups.length)
    lines.push(
      `- Proposed follow-ups (filed by workers; nothing runs until you or the person queue it): ${followups.length}: ${[...followups]
        .sort((a, b) => a.priority - b.priority)
        .slice(0, 8)
        .map((x) => `${x.id} P${x.priority} "${x.title.slice(0, 60)}"`)
        .join(
          "; ",
        )}${followups.length > 8 ? "; …" : ""}. Queue what moves the core of a product forward or fixes something that matters (a security hole, data loss, a broken flow): \`radar status <id> todo\`. Cancel the polish with a reason (\`radar patch ticket <id> --status cancelled\`), or leave it in the backlog. \`radar list --status backlog\` shows them all.`,
    );
  lines.push(`- Rules: ${accepted} accepted (these reach agents), ${candidates} candidates learned but not yet proposed.`);

  // Pull requests.
  const watchOnly = shepherdOffNote(db, c.cfg);
  if (watchOnly)
    lines.push(
      `- **${watchOnly.text}.** A starved stream may be this. Switch on the PRs that should get rounds (\`radar pr shepherd on <o/r#n>…\`); the default is the person's choice, so ask them before switching it back on.`,
    );
  const prs = listPrs(db, { open: true });
  if (prs.length) {
    const st = prs.map((r) => ({ r, s: prStatus(r) }));
    const work = st.filter((x) => x.s?.items.length);
    const asked = st.filter((x) => x.s?.asked);
    const short = (xs: typeof st) => xs.map((x) => x.r.key.replace(/^[^/]+\//, ""));
    const byStage = PR_STAGES.map((g) => ({ g, xs: st.filter((x) => (x.s ? prStage(x.s.snap) : "other") === g) })).filter(
      (x) => x.xs.length,
    );
    const poll = lastJobRun(db, "pr-poll");
    const rate = poll?.status === "ok" ? (JSON.parse(poll.note) as { rate?: { remaining: number; limit: number } | null }).rate : null;
    const off = prs.filter((r) => !r.shepherd).length;
    lines.push(
      `- Pull requests Radar follows: ${prs.length} (${prs.length - off} shepherded, ${off} only watched); ${work.length} with things a round would fix${work.length ? ` (${short(work.slice(0, 5)).join(", ")})` : ""}. By stage: ${byStage
        .map(
          ({ g, xs }) =>
            `${xs.length} ${STAGE_WORDS[g]}${g === "other" ? "" : ` (${short(xs.slice(0, 5)).join(", ")}${xs.length > 5 ? ", …" : ""})`}`,
        )
        .join(
          "; ",
        )}. Asking the person's review now: ${asked.length}${asked.length ? ` (${short(asked.slice(0, 5)).join(", ")})` : ""}. Last read ${poll ? `${ago(poll.at)} ago` : "never"}${rate ? `; GitHub budget ${rate.remaining}/${rate.limit} this hour` : ""}. \`radar pr list [--stage S] [--review]\`. Shepherding spends workers on each PR's rounds: when higher-value work needs the budget, switch it off (\`radar pr shepherd off <o/r#n>…\` or \`--all\`) and back on later; a round you queue by hand still runs.`,
    );
  }

  const lesson = briefLesson(db);
  if (lesson) lines.push(`- Briefs: ${lesson}`);

  // What was promised (in meetings, chats, the journal).
  const open = listCommitments(db, { status: "open" });
  if (open.length) {
    const now = nowMs();
    const day = 86_400_000;
    const overdue = open.filter((x) => x.due_at !== null && now >= x.due_at + day);
    const soon = open.filter((x) => x.due_at !== null && now < x.due_at + day && x.due_at <= now + 3 * day);
    const show = (xs: typeof open) =>
      xs
        .slice(0, 4)
        .map((x) => `${x.mine ? "the person" : x.owner}: ${x.text.slice(0, 70)} (${local(x.due_at as number, "date")}, ${x.id})`)
        .join("; ");
    lines.push(
      `- Commitments: ${open.length} open, ${open.filter((x) => x.mine).length} of them the person's.${overdue.length ? ` Overdue: ${show(overdue)}.` : ""}${soon.length ? ` Due in the next 3 days: ${show(soon)}.` : ""} \`radar get commitments --status open\`.`,
    );
  }

  // Models: what's held, so the lead knows which work is falling through (src/harness/routes.ts).
  const routed = Object.keys(cfg.routes ?? {}).length;
  const heldAccounts = heldNow(db, nowMs(), knownAccounts(cfg)).map(
    (h) => `${scopeText(h)} held until ${local(h.until, "time")} (${h.kind})`,
  );
  lines.push(
    `- Models: ${routed ? `configurations set for ${routed} role(s)` : `none chosen: every role runs on harness ${cfg.harness}`}${heldAccounts.length ? `; ${heldAccounts.join("; ")}: roles on it fall through to their next configuration` : ""}. \`radar models brief\` lists what you may use, with cost, speed and record.`,
  );
  // While a connection is held: what each worker role starts on now, so nothing needs checking role by role.
  if (heldAccounts.length) {
    const now = nowMs();
    const runsOn = listRoleInfo(c.home)
      .filter((r) => r.kind === "worker")
      .map((r) => {
        const p = routeForWork(
          cfg,
          c.home,
          { role: r.name },
          { installed: c.available ?? installed, held: (_a, r) => (routeHold(db, now, r) ? "held" : null) },
        );
        if (!p.route) return `${r.name}: nothing can run (it waits)`;
        return `${r.name} → ${routeText(p.route)}${p.index > 0 ? " (a fallback)" : ""}`;
      });
    if (runsOn.length) lines.push(`  Starting now, by role: ${runsOn.join("; ")}.`);
  }

  // Roles the lead may give tickets: what each is and what it's for, so a ticket gets the right one (src/roles/).
  const workers = withMakers(c.db, listRoleInfo(c.home)).filter((r) => r.kind === "worker");
  lines.push(
    `- Roles for tickets (\`--role <name>\` on radar new or patch; none: coder with a repo, researcher without; \`radar role show <name>\`):${workers.map((r) => `\n  - ${r.name}${r.origin === "built-in" && r.layer !== "plugin" ? "" : ` (${leadsWords(originTag(r))})`}: ${r.description}`).join("")}`,
  );

  // Repos.
  for (const r of listRepos(db)) {
    const slots = slotsOf(db, r.name);
    lines.push(
      `- Repo ${r.name} (${r.path}): ${slots.filter((s) => s.state === "leased").length} of ${r.pool_size} checkouts in use; branches ${r.branch_prefix}<title words> (older tickets ${r.branch_prefix}<title words>-<id>) from ${r.base}; ${r.push_remote ? `pushes to ${r.push_remote} on ${r.push_on}` : "never pushes"}; work lands ${r.land === "local" ? "locally (radar land), unless a ticket says --land pr" : "as PRs, unless a ticket, its epic or its stream says --land local"}; install: ${r.install?.length ? r.install.join(" ") : "none set"}.`,
    );
  }
  if (!listRepos(db).length) lines.push("- No repos yet: coding tickets need one (radar repo add <path>).");

  // Workstreams: what each is for and where it stands (goal, milestone, ready/running/blocked, free capacity), how far
  // you may drive it, and whether it's held or starved (src/tasks/streams.ts, src/tasks/autonomy.ts, src/tasks/drive.ts).
  const streams = listStreams(db);
  const { states } = streamStates(db, cfg);
  const general = states.find((x) => !x.stream);
  const generalHold = holdOf(cfg, null);
  if (streams.length) {
    const count = streamCounts(db, new Set(readyTickets(db, nowMs()).map((t) => t.id)), streams);
    const each = (name: string | null) => count.get(name) ?? { open: 0, running: 0, ready: 0 };
    const desc = streams.map((s) => {
      const n = each(s.name);
      const st = states.find((x) => x.stream?.name === s.name);
      const co = Object.entries(s.checkouts)
        .map(([r, k]) => `${k} ${r}`)
        .join(", ");
      const m = [
        ...(s.match.bases ?? []).map((b) => `base ${b}`),
        ...(s.match.epics ?? []).map((e) => `epic ${e}`),
        ...(s.match.repos ?? []).map((r) => `repo ${r}`),
        ...(s.match.titles ?? []).map((t) => `titles /${t}/`),
      ];
      const free = Math.max(0, s.reserve - n.running);
      const parts = [
        s.goal ? `goal: ${s.goal}` : "",
        s.milestone ? `milestone: ${s.milestone}${s.done_when ? ` (done when ${s.done_when})` : ""}` : "",
        `${n.ready} ready, ${n.running} running, ${st?.blocked ?? 0} blocked, ${st?.planned ?? 0} planned in backlog`,
        s.reserve ? `${free} of its ${s.reserve} reserved worker(s) free${st?.lent ? " (lent to General)" : ""}` : "no reserved workers",
        s.on_demand ? "on demand: it runs work as it arrives and has nothing of its own to plan" : "",
        `autonomy ${autonomyLine(autonomyOf(cfg, s))}`,
      ].filter(Boolean);
      const flagsOf = [
        s.held_since !== null ? holdText(s).replace(/^held/, "HELD") : "",
        st?.starved ? "STARVED: nothing ready or running; plan its next batch into todo, or hold it" : "",
      ].filter(Boolean);
      return `\n  - ${s.name}${flagsOf.length ? ` [${flagsOf.join("; ")}]` : ""}: ${parts.join("; ")}. Matches ${m.length ? `${m.join(", ")}, ` : ""}label stream:${s.name}; reserves ${s.reserve} worker(s)${co ? ` and checkouts ${co}` : ""}${s.lend ? ", lends when idle" : ""}${s.cap !== null ? `, cap ${s.cap}` : ""}${s.default_base ? `, new work starts from ${s.default_base}` : ""}${s.land ? `, lands ${s.land}` : ""}`;
    });
    const g = each(null);
    const gFlags = [
      generalHold.held_since !== null ? holdText(generalHold).replace(/^held/, "HELD") : "",
      general?.starved ? "STARVED: nothing ready or running; plan its next batch into todo, or hold it" : "",
    ].filter(Boolean);
    lines.push(
      `- Workstreams:${desc.join("")}\n  - General (everything else)${gFlags.length ? ` [${gFlags.join("; ")}]` : ""}: ${g.ready} ready, ${g.running} running, ${general?.blocked ?? 0} blocked; ${general?.idleWorkers ?? 0} of ${cfg.maxWorkers} workers idle; autonomy ${autonomyLine(autonomyOf(cfg, null))}.\n  A ticket joins a stream by what it matches, or by hand with radar new … --stream <name> (a follow-up joins its source's); filed without --base, it starts from the stream's default base; radar stream shows them. A stream that only runs work arriving on its own (review requests) is on demand (radar stream set <name> --on-demand): never starved, never planned; don't hold it to quiet the news, a hold stops that work too. Autonomy: 0 off (only the person queues; what you file is a proposal), 1 ask (what you queue waits for the person's yes), 2 queue (you queue your planned work). HELD: no new work in it starts and you don't queue there (rounds, reviews and step-backs on its open PRs still run, unless it's held with --all: everything); work for later goes in backlog with --why, and the hold ends with radar stream resume <name>.`,
    );
  } else {
    const a = autonomyOf(cfg, null);
    if (generalHold.held_since !== null)
      lines.push(
        `- HELD: everything is ${holdText(generalHold)}. No new work starts${generalHold.held_all ? ", nor rounds on open PRs (held with --all)" : " (rounds on open PRs still run)"} and you don't queue work; what's for later goes in backlog with --why, and the hold ends with radar stream resume general.`,
      );
    if (a.effective !== 3 || a.pinned || a.max !== 3)
      lines.push(
        `- Autonomy: ${autonomyLine(a)} (0 off: only the person queues, what you file is a proposal; 1 ask: what you queue waits for the person's yes; 2 queue: you plan a stream that runs dry; 3 plan: a plan pass does, and you hear what it queued).`,
      );
  }
  lines.push(...capabilityBrief({ db, cfg, home: c.home }));

  // Since last time.
  if (o.since) {
    const done: Brief[] = doneSince(db, o.since);
    const failed: Brief[] = failedSince(db, o.since);
    const answered = answeredSince(db, o.since);
    const bits = [
      done.length
        ? `${done.length} finished (${done
            .slice(0, 3)
            .map((t) => t.id)
            .join(", ")}${done.length > 3 ? ", …" : ""})`
        : "",
      failed.length
        ? `${failed.length} failed or retrying (${failed
            .slice(0, 3)
            .map((t) => t.id)
            .join(", ")}${failed.length > 3 ? ", …" : ""})`
        : "",
      answered ? `${answered} decision(s) answered` : "",
    ].filter(Boolean);
    lines.push(`- Since you last talked (${local(o.since)}): ${bits.length ? bits.join("; ") : "nothing finished or failed"}.`);
  }

  for (const f of BRIEFING.list()) lines.push(...f({ db: c.db, home: c.home, cfg }));
  const problems = setupProblems(db, home, cfg);
  if (problems.length)
    lines.push("", "## Needs fixing", "Tell the person about these early; most are one command.", ...problems.map((p) => `- ${p}`));
  return lines.join("\n");
}
