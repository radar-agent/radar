// `radar conductor`: the queue loop with everything it drives wired in (Herdr tabs for workers, the lead's waker, the
// PR follower, limit checks, services, git host webhooks).

import type { Db } from "../data/db.ts";
import { startHooks } from "../forge/hooks.ts";
import { forgeFor } from "../forge/router.ts";
import { Herdr } from "../herdr/client.ts";
import { HerdrLauncher } from "../herdr/launcher.ts";
import { HerdrWakeIO } from "../herdr/wake-io.ts";
import { LeadWaker } from "../lead/wake.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { setKnown } from "../lib/redact.ts";
import { RADAR_CMD, tabEnv } from "../lib/self.ts";
import { PrWatcher } from "../prs/prs.ts";
import { allValues } from "../secrets/vault.ts";
import { allServices } from "../services/index.ts";
import { sourceCtx } from "../services/pipelines.ts";
import { pollServices } from "../services/service.ts";
import { runConductor, tick } from "./conductor.ts";
import { checkLimit } from "./limit-check.ts";

type Ctx = { db: Db; home: Home; cfg: Config; log: Logger; actor: string };

/** One tick (`once`: returns what it did), or the loop until SIGINT or SIGTERM. */
export async function startConductor(c: Ctx, once: boolean): Promise<Awaited<ReturnType<typeof tick>> | null> {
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
    prWatcher: new PrWatcher({ db: c.db, home: c.home, cfg: c.cfg, log: c.log, gh }),
    limitCheck: (account: string) => void checkLimit({ db: c.db, home: c.home, log: c.log }, account),
    services: {
      tick: () => pollServices(sourceCtx({ db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor: "conductor" }), allServices(c.cfg)),
    },
    workCommand: (id: string, epoch: number) => `${RADAR_CMD} work ${id} --epoch ${epoch}`,
  };
  if (once) return await tick(cc);
  const ac = new AbortController();
  for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => ac.abort());
  // Webhooks from your git hosts make the PR follower read at once (src/forge/hooks.ts).
  const hooks = await startHooks(c, () => cc.prWatcher.soon());
  if (hooks) c.log.info("forge.hooks_up", `listening for git host webhooks on port ${hooks.port}`);
  await runConductor(cc, ac.signal);
  hooks?.close();
  return null;
}
