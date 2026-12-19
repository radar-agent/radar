// `radar hub [--port N]`: where worker machines reach this one (src/node/hub.ts; docs/plans/machines.md).

import { RESTART_EXIT, watchCode } from "../../lib/restart.ts";
import { hubAddresses, hubCert, hubUrl } from "../../machines/trust.ts";
import { startHub } from "../../node/hub.ts";
import { flag } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "hub",
  help: `radar hub [--port N]           where worker machines reach this one (HTTPS on every interface; radar opens it in a tab
                               once a machine is added)`,
  context: { proc: "hub", console: "info" },
  run: async (c, a) => {
    const port = flag(a, "port") !== undefined ? Number(flag(a, "port")) : c.cfg.hubPort;
    const { fingerprint } = hubCert(c.home);
    const h = await startHub({ db: c.db, home: c.home, log: c.log }, { port });
    c.log.info("hub.up", `the hub is listening on port ${h.port}`);
    const addrs = hubAddresses(h.port);
    out(
      [
        `The hub is up: ${hubUrl({ hubUrl: c.cfg.hubUrl, hubPort: h.port })}`,
        ...(addrs.length > 1 ? [`It listens on every address this machine has: ${addrs.join(", ")}`] : []),
        `Certificate fingerprint (worker machines pin it): ${fingerprint}`,
        "Add a worker machine: radar machine add <name>",
      ].join("\n"),
    );
    // Until Radar's code changes on disk: then it restarts on the new (src/lib/restart.ts).
    await new Promise<void>((resolve) => watchCode({ what: "the hub", log: c.log, onNew: resolve }));
    h.close();
    return RESTART_EXIT;
  },
});
