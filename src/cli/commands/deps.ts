// `radar deps [-- pnpm add <pkg>]`: brings the ticket's checkout's dependencies up to date, or runs one package-manager
// command there, with the registry credentials Radar holds. The output is redacted; the credentials stay in this
// process.
import { spawnSync } from "node:child_process";
import { redact, setKnown } from "../../lib/redact.ts";
import { ensureDeps, slotOfTicket } from "../../pool/pool.ts";
import { installEnv } from "../../pool/registries.ts";
import { allValues } from "../../secrets/vault.ts";
import { flag, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { poolCtx } from "../context.ts";
import { out } from "../output.ts";

const INSTALLERS = new Set(["pnpm", "npm", "yarn", "bun"]);

export default defineCommand({
  name: "deps",
  help: "radar deps [--ticket <id>] [-- pnpm add <pkg>]   (in a worker, or for --ticket) install with the registry credentials Radar holds",
  context: { proc: "deps", console: "info" },
  run: (c, a) => {
    const ticket = process.env.RADAR_TICKET ?? flag(a, "ticket") ?? null;
    const slot = ticket ? slotOfTicket(c.db, ticket) : null;
    const argv = a.pos;
    if (!argv.length) {
      if (!ticket || !slot) throw new UsageError("radar deps runs in a worker (or with --ticket <id>) whose ticket has a checkout");
      ensureDeps(poolCtx(c), ticket);
      return out("dependencies are up to date");
    }
    const [cmd, ...args] = argv;
    if (!INSTALLERS.has(cmd as string))
      throw new UsageError(`radar deps runs a package manager (pnpm, npm, yarn, bun), not ${cmd}: radar deps -- pnpm add <pkg>`);
    const cwd = slot?.path ?? process.cwd();
    setKnown(allValues({ home: c.home, db: c.db }));
    const r = spawnSync(cmd as string, args, {
      cwd,
      env: { ...process.env, ...installEnv(c.home, c.cfg, c.db, cwd) },
      encoding: "utf8",
      maxBuffer: 64 * 2 ** 20,
      timeout: 30 * 60_000,
    });
    process.stdout.write(redact(r.stdout ?? ""));
    process.stderr.write(redact(r.stderr ?? ""));
    return r.status ?? 1;
  },
});
