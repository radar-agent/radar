// `radar conductor`: the queue loop with everything it drives wired in (Herdr tabs for workers, the lead's waker, the
// PR follower, limit checks, git host webhooks), and what modules add to its loop (src/conductor/jobs.ts).

import type { Db } from "../data/db.ts";
import { keepHooks } from "../forge/hooks.ts";
import { forgeFor } from "../forge/router.ts";
import { Herdr } from "../herdr/client.ts";
import { HerdrLauncher } from "../herdr/launcher.ts";
import { HerdrWakeIO } from "../herdr/wake-io.ts";
import { LeadWaker } from "../lead/wake.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { setKnown } from "../lib/redact.ts";
import { watchCode } from "../lib/restart.ts";
import { RADAR_CMD, tabEnv } from "../lib/self.ts";
import { followApart, PrWatcher } from "../prs/follow.ts";
import { allValues } from "../secrets/vault.ts";
import { runConductor, tick } from "./conductor.ts";
import { checkLimit } from "./limit-check.ts";

type Ctx = { db: Db; home: Home; cfg: Config; log: Logger; actor: string };

/** Runs the conductor: one tick (`once`: returns what it did), or the loop until it's stopped. Returns "restart" when it
 *  stopped to restart on new code, "terminated" when a SIGTERM stopped it, which its tab restarts it after
 *  (src/lib/restart.ts), and null for Ctrl-C. */
export async function startConductor(c: Ctx, once: boolean): Promise<Awaited<ReturnType<typeof tick>> | "restart" | "terminated" | null> {
  setKnown(allValues(c)); // the conductor's logs and events mask the vault's values by name
  const launcher = new HerdrLauncher(new Herdr(), c.cfg.workspace, c.home.root, c.db);
  const herdr = new Herdr();
  const gh = forgeFor(c);
  const cc = {
    db: c.db,
    home: c.home,
    cfg: c.cfg,
    log: c.log,
    launcher,
    baseEnv: tabEnv(c.home),
    waker: new LeadWaker(c, new HerdrWakeIO(herdr, c.cfg.workspace)),
    gh,
    prWatcher: new PrWatcher({ db: c.db, home: c.home, cfg: c.cfg, log: c.log, gh }, () => followApart(c)),
    limitCheck: (account: string, model?: string) => void checkLimit({ db: c.db, home: c.home, log: c.log }, account, undefined, model),
    workCommand: (id: string, epoch: number) => `${RADAR_CMD} work ${id} --epoch ${epoch}`,
    fetch: globalThis.fetch,
  };
  if (once) return await tick(cc);
  const ac = new AbortController();
  let end: "restart" | "terminated" | null = null;
  const stop = (why: typeof end) => {
    end ??= why;
    ac.abort();
  };
  process.on("SIGINT", () => stop(null));
  process.on("SIGTERM", () => {
    c.log.warn("conductor.killed", "something outside Radar stopped the conductor (SIGTERM); its tab starts it again");
    stop("terminated");
  });
  // Webhooks from your git hosts make the PR follower read at once; modules' own arrive beside them (src/forge/hooks.ts).
  const hooks = keepHooks(c, () => cc.prWatcher.soon());
  const code = watchCode({
    what: "the conductor",
    log: c.log,
    onNew: () => stop("restart"),
  });
  await runConductor(cc, ac.signal);
  code.stop();
  hooks.close();
  return end;
}
