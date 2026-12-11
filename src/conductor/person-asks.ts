// What only the person can fix, asked of them in their inbox: a connection that lost its login, and a machine that
// can't ready a repo's checkouts (its setup fails for ticket after ticket). One ask per problem, however long it lasts;
// answering it does what the fix needs from Radar (src/inbox/asks.ts: the hold lifts, the machine is rechecked), and
// it's withdrawn once the problem is gone without it.
import type { Db } from "../data/db.ts";
import { lastAgentExit, lastLimitLiftedSeq, lastResumedSeq } from "../data/queries/conductor.ts";
import { isLoggedOut } from "../harness/down.ts";
import { harnessLabel } from "../harness/registry.ts";
import { type Ask, CONNECTION_LOGIN_REF, createAsk, listAsks, MACHINE_SETUP_REF, withdrawAsk } from "../inbox/asks.ts";
import { local } from "../lib/time.ts";
import { healthRows } from "../machines/health.ts";

const openWith = (db: Db, prefix: string): { ask: Ask; ref: string }[] =>
  listAsks(db, { status: "open", for: "person" }).flatMap((ask) => {
    const ref = ask.context.find((r) => r.startsWith(prefix));
    return ref ? [{ ask, ref }] : [];
  });

/** Asks the person to log in to `account` (harness/connection) again, unless an ask for it is open. */
export function askLogin(db: Db, account: string, why: string, until: number): Ask {
  const ref = `${CONNECTION_LOGIN_REF}${account}`;
  const open = openWith(db, ref).find((x) => x.ref === ref);
  if (open) return open.ask;
  const label = harnessLabel(account.split("/")[0] ?? account);
  return createAsk(db, "conductor", {
    question: `${label} isn't logged in (${account}), so no work starts on it. Log in to it again, then tell Radar`,
    why: `It said: "${why.slice(0, 300)}". Only you can log in. Until then each role uses its next configuration, or waits if it has none. One worker tries ${account} again at ${local(until, "time")}, and the wait doubles each time it's still logged out (up to two hours); nothing else starts it meanwhile.`,
    options: [{ choice: "I've logged in: start work on it again" }, { choice: "Leave it held for now" }],
    recommend: null,
    context: [ref],
  });
}

/** Asks the person to fix `machine` for `repo`, whose checkouts no ticket can ready, unless an ask for it is open. */
export function askSetup(db: Db, o: { machine: string; repo: string; step: string; output: string; tickets: number; retry: number }): Ask {
  const ref = `${MACHINE_SETUP_REF}${o.machine}|${o.repo}`;
  const open = openWith(db, ref).find((x) => x.ref === ref);
  if (open) return open.ask;
  const tail = o.output.trim().split("\n").slice(-6).join("\n");
  return createAsk(db, "conductor", {
    question: `${o.machine} can't ready ${o.repo}'s checkouts: its ${o.step} step fails for every ticket. Fix it, then tell Radar`,
    why: `${o.tickets} different tickets failed it in a row with none getting through, so it's the machine or the step, not one branch. The last output:\n${tail}\n\n${o.repo}'s work waits for ${o.machine} (no ticket spends an attempt). One ticket tries again at ${local(o.retry, "time")}, and the wait doubles each time it fails. If it's the step itself, radar repo step ${o.repo} changes it.`,
    options: [{ choice: "It's fixed: try again now" }, { choice: "Leave it: keep trying on its own" }],
    recommend: null,
    context: [ref],
  });
}

/** Withdraws the asks whose problem is gone without an answer: the connection ran again (or was resumed), or the
 *  machine readied a checkout (or was rechecked). Each conductor tick. */
export function settlePersonAsks(db: Db): number {
  let n = 0;
  for (const { ask, ref } of openWith(db, CONNECTION_LOGIN_REF)) {
    const account = ref.slice(CONNECTION_LOGIN_REF.length);
    const last = lastAgentExit(db, account);
    const lifted = Math.max(lastLimitLiftedSeq(db, account) ?? 0, lastResumedSeq(db) ?? 0);
    const ran = last !== undefined && last.at > ask.created_at && !isLoggedOut(String(last.payload.why ?? ""));
    const resumed = lifted > (last?.seq ?? 0);
    if (ran || resumed) {
      withdrawAsk(db, "conductor", ask.id, ran ? `${account} ran again` : `${account} was resumed`);
      n++;
    }
  }
  for (const { ask, ref } of openWith(db, MACHINE_SETUP_REF)) {
    const [machine = "", repo = ""] = ref.slice(MACHINE_SETUP_REF.length).split("|");
    // Its health row goes when a run readies a checkout there, or it's rechecked (src/machines/health.ts).
    if (!healthRows(db).some((h) => h.machine === machine && h.repo === repo)) {
      withdrawAsk(db, "conductor", ask.id, `${machine} readied a ${repo} checkout`);
      n++;
    }
  }
  return n;
}
