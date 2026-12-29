// The PR follower's reads on their own schedule. A read asks each git host about every PR, and one that isn't answering
// takes a minute a request to say so, so the conductor's loop never makes one: `radar pr follow` does, in a process of
// its own, and the loop reads how it went from its `pr-poll` record.
import { spawn } from "node:child_process";
import type { Socket } from "node:net";
import { lastPoll } from "../data/queries/prs.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import { BIN, tabEnv } from "../lib/self.ts";
import { local, nowMs } from "../lib/time.ts";
import { type PrCtx, repoSlugs, type SyncReport, syncPrs } from "./prs.ts";
import { requestUnreviewed } from "./unreviewed.ts";

/** How long a read may take before it's stopped and counts as failed. */
const READ_TIMEOUT_MS = 10 * 60_000;
/** The follower reads again this long after a host says its request budget is used up. */
const LIMITED_MS = 15 * 60_000;

/** After a read: requests the person's review on PRs nobody is reviewing (prUnreviewed). Apart from syncPrs, which a dry
 *  run drives against the real forge. */
export const askForReviews = (c: PrCtx): string[] =>
  requestUnreviewed(
    c,
    c.actor ?? "conductor",
    repoSlugs(c).map((x) => x.slug),
  );

/** Whether a read left little enough of the hosts' request budget that the next waits for it to be given again. */
const low = (rate: SyncReport["rate"] | undefined): rate is NonNullable<SyncReport["rate"]> => !!rate && rate.remaining < rate.limit * 0.1;

/** One read, everything it leads to, and its `pr-poll` record. A read that fails is recorded and thrown. */
export function followPrs(c: PrCtx, now = nowMs()): SyncReport & { asked: string[] } {
  const record = (status: "ok" | "error", note: string) => jobRuns.insert(c.db, { job: "pr-poll", at: now, status, note });
  let r: SyncReport;
  let asked: string[] = [];
  try {
    r = syncPrs(c);
    if (!low(r.rate)) asked = askForReviews(c);
  } catch (e) {
    record("error", (e as Error).message.slice(0, 500));
    throw e;
  }
  record("ok", JSON.stringify({ read: r.read, detailed: r.detailed, rate: r.rate }));
  if (r.queued.length || r.closed.length || r.settled.length || r.escalated.length || r.reviews.length)
    c.log.info(
      "pr.sync",
      `${r.read} PR(s): ${r.queued.length} queued for work, ${r.reviews.length} to review, ${r.settled.length} ready for you, ${r.closed.length} closed, ${r.escalated.length} escalated`,
    );
  return { ...r, asked };
}

/** `radar pr follow` in a process of its own; resolves when it ends, and throws with what it printed when it failed. */
export function followApart(c: Pick<PrCtx, "home">): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, "pr", "follow"], {
      cwd: c.home.root,
      env: { ...process.env, ...tabEnv(c.home) },
      stdio: ["ignore", "ignore", "pipe"],
    });
    // It ends by itself, so a conductor that's stopping doesn't stay for it.
    child.unref();
    (child.stderr as Socket).unref();
    let said = "";
    child.stderr.on("data", (d) => (said = `${said}${d}`.slice(-2000)));
    const timer = setTimeout(() => {
      said = `the read didn't end within ${READ_TIMEOUT_MS / 60_000} minutes`;
      child.kill("SIGKILL");
    }, READ_TIMEOUT_MS).unref();
    const done = (why: string | null) => {
      clearTimeout(timer);
      if (why === null) resolve();
      else reject(new Error(why));
    };
    child.on("error", (e) => done(e.message));
    child.on("close", (code, signal) => done(code === 0 ? null : said.trim() || `the read ended with ${signal ?? `exit ${code}`}`));
  });
}

/** Follows PRs on a schedule: a read every prPollMs, one at a time, later when a host's request budget runs low. */
export class PrWatcher {
  private next = 0;
  private readonly c: PrCtx;
  private readonly read: () => unknown;
  /** `read`: makes one read and its record (here, unless the caller runs it somewhere else). */
  constructor(c: PrCtx, read: () => unknown = () => followPrs(c)) {
    this.c = c;
    this.read = read;
  }
  /** A webhook said a PR changed: read within a couple of seconds (several in a burst make one read), unless the
   *  budget is low (then the next read stays where the backoff put it). */
  soon(now = nowMs()): void {
    if (this.next - now > this.c.cfg.prPollMs) return;
    this.next = Math.min(this.next, now + 2000);
  }
  /** Makes a read when one is due. Returns whether it read. */
  async tick(now = nowMs()): Promise<boolean> {
    if (this.c.cfg.prWatch === "off" || now < this.next) return false;
    this.next = now + this.c.cfg.prPollMs;
    let ok = true;
    try {
      await this.read();
    } catch (e) {
      ok = false;
      const why = (e as Error).message;
      this.c.log.warn("pr.sync_failed", why);
      // A read that ended before it could say so (stopped, crashed) failed too.
      if ((lastPoll(this.c.db).failed?.at ?? 0) < now)
        jobRuns.insert(this.c.db, { job: "pr-poll", at: now, status: "error", note: why.slice(0, 500) });
    }
    this.pace(now);
    return ok;
  }
  /** Puts the next read off when the last one says a host's budget is low or used up. */
  private pace(now: number): void {
    const last = lastPoll(this.c.db);
    if (last.failed) {
      if (/rate limit/i.test(last.failed.why)) this.next = Math.max(this.next, now + LIMITED_MS);
      return;
    }
    const rate = (JSON.parse(last.note ?? "{}") as Partial<SyncReport>).rate;
    if (!low(rate)) return;
    this.next = Math.max(this.next, Temporal.Instant.from(rate.resetAt).epochMilliseconds);
    this.c.log.warn("pr.rate_low", `GitHub budget low (${rate.remaining}/${rate.limit}); next read at ${local(this.next, "time")}`);
  }
}
