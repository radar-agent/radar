// The GitHub adapter (src/forge/adapter.ts): github.com and GitHub Enterprise servers, reached through the GitHub CLI's
// own login (`gh auth login`), so Radar holds no GitHub token. An entry's `user` picks one of gh's accounts.
import { run } from "../../lib/run.ts";
import { nowMs } from "../../lib/time.ts";
import type { Connect, ForgeAdapter } from "../adapter.ts";
import { GhCli, plainGh } from "./github.ts";

let ghHosts: { at: number; hosts: string[] } | null = null;
/** Hosts the GitHub CLI is logged in to (github.com, GitHub Enterprise servers), read from `gh auth status --json
 *  hosts` without tokens. Cached for a minute. */
export function githubHosts(): string[] {
  if (ghHosts && nowMs() - ghHosts.at < 60_000) return ghHosts.hosts;
  const r = run("gh", ["auth", "status", "--json", "hosts"], { timeoutMs: 15_000, env: plainGh(), input: "" });
  let hosts: string[] = [];
  try {
    hosts = Object.keys((JSON.parse(r.stdout) as { hosts?: Record<string, unknown> }).hosts ?? {}).map((h) => h.toLowerCase());
  } catch {}
  ghHosts = { at: nowMs(), hosts };
  return hosts;
}

/** The environment one gh command gets to act on `host` as `user` (gh's default account when there's none). */
function ghEnv(o: Connect): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...plainGh(), GH_HOST: o.host };
  if (o.user) {
    const t = run("gh", ["auth", "token", "-u", o.user, "-h", o.host], { timeoutMs: 15_000, input: "" });
    if (!t.ok) throw new Error(`gh has no login for ${o.user} on ${o.host} (gh auth login -h ${o.host})`);
    env[o.host === "github.com" ? "GH_TOKEN" : "GH_ENTERPRISE_TOKEN"] = t.stdout.trim();
  }
  return env;
}

export const github: ForgeAdapter = {
  name: "github",
  kinds: ["github"],
  label: () => "GitHub",
  follows: true,
  auth: "login",
  publicHosts: { "github.com": "github.com", "ssh.github.com": "github.com" },
  knownHosts: githubHosts,
  nested: false,
  rateLimited: true,
  hookEvents: "pull requests, pull request reviews and their comments, check runs and statuses",
  setup:
    "github.com, and a GitHub Enterprise server the GitHub CLI is logged in to, need nothing. Add one here only to choose which gh account Radar uses, for the whole host or some owners.",
  problem: (host, entry) =>
    entry?.user || githubHosts().includes(host) ? null : `the GitHub CLI isn't logged in there (gh auth login -h ${host})`,
  connect: (o) => new GhCli({ host: o.host, user: o.user ?? null }),
  who: (o) => {
    const r = run("gh", ["api", "user", "-q", ".login"], { timeoutMs: 20_000, env: ghEnv(o), input: "" });
    if (!r.ok) throw new Error(r.stderr.trim().split("\n")[0] || "gh couldn't reach it");
    return r.stdout.trim();
  },
};
