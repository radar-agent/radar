// `radar deps [--env NAME=<registry>] [-- pnpm add <pkg>]`: brings the ticket's checkout's dependencies up to date, or
// runs one command that installs packages there (a package manager, or an image build) with the registry credentials
// Radar holds. The output is redacted; the credentials stay in this process.
import { spawnSync } from "node:child_process";
import type { Db } from "../../data/db.ts";
import type { Config } from "../../lib/config.ts";
import type { Home } from "../../lib/home.ts";
import { redact, setKnown } from "../../lib/redact.ts";
import { ensureDeps, slotOfTicket } from "../../pool/pool.ts";
import { installEnv, registryToken } from "../../pool/registries.ts";
import { allValues } from "../../secrets/vault.ts";
import { flag, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { poolCtx } from "../context.ts";
import { out } from "../output.ts";

const INSTALLERS = new Set(["pnpm", "npm", "yarn", "bun"]);
/** A container image build, whose own install step reads its token from a build secret. */
const isImageBuild = (argv: string[]) => /^(docker|podman) ((buildx|compose|image) )?build( |$)/.test(argv.join(" "));

/** The variable `--env NAME=<registry>` asks for: that registry's token, under the name the command reads it by. */
function tokenEnv(c: { home: Home; cfg: Config; db: Db }, spec: string | undefined): Record<string, string> {
  if (spec === undefined) return {};
  const [, name, host] = /^([A-Za-z_]\w*)=(\S+)$/.exec(spec) ?? [];
  if (!name || !host) throw new UsageError("--env NAME=<registry>: --env GITHUB_TOKEN=npm.pkg.github.com");
  const t = registryToken(c.home, c.cfg, c.db, host);
  if (!t.ok) throw new UsageError(`no token for ${host} on this machine: ${t.why} (radar registry list)`);
  return { [name]: t.value };
}

export default defineCommand({
  name: "deps",
  help: "radar deps [--ticket <id>] [--env NAME=<registry>] [-- pnpm add <pkg>]   (in a worker, or for --ticket) install with the registry credentials Radar holds; --env: that registry's token under a name the command reads, for an image build's secret (--env GITHUB_TOKEN=npm.pkg.github.com -- docker build …)",
  flags: ["ticket", "env"],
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
    if (!INSTALLERS.has(cmd as string) && !isImageBuild(argv))
      throw new UsageError(
        `radar deps runs a package manager (pnpm, npm, yarn, bun) or an image build (docker build), not ${cmd}: radar deps -- pnpm add <pkg>`,
      );
    const cwd = slot?.path ?? process.cwd();
    const held = { ...installEnv(c.home, c.cfg, c.db, cwd), ...tokenEnv(c, flag(a, "env")) };
    const tokens = Object.entries(held).filter(([k]) => !/^npm_config_(?!.*_authToken$)/i.test(k));
    setKnown(new Map([...allValues({ home: c.home, db: c.db }), ...tokens]));
    const r = spawnSync(cmd as string, args, {
      cwd,
      env: { ...process.env, ...held },
      encoding: "utf8",
      maxBuffer: 64 * 2 ** 20,
      timeout: 30 * 60_000,
    });
    process.stdout.write(redact(r.stdout ?? ""));
    process.stderr.write(redact(r.stderr ?? ""));
    return r.status ?? 1;
  },
});
