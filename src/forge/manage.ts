// Connecting git hosts: what `radar forge` and the web UI's Git hosts page both do (src/forge/hosts.ts for the model).
// Adding one checks its entry and its token, and connects to it, before anything is saved.
import type { Db } from "../data/db.ts";
import { event } from "../data/db.ts";
import { githubHosts, githubRepoOf, parseRemote, remoteUrl, sshHostname } from "../github/remote.ts";
import { type Config, patchConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { hubAddresses } from "../machines/trust.ts";
import { listRepos, type Repo } from "../pool/repos.ts";
import { listSecrets, setSecret } from "../secrets/vault.ts";
import type { ForgeKind } from "./forge.ts";
import { newHookSecret } from "./hooks.ts";
import { type ForgeHost, forgeProblem, forgeRepo, forgeRepoOf, normalForgeHost } from "./hosts.ts";
import { testForge } from "./router.ts";

export class ForgeSetupError extends Error {
  override name = "ForgeSetupError";
}

/** Connecting a host, its webhook and their secrets is the person's: an agent that could would hold the credential
 *  (a webhook's secret is printed when it's made). The policy refuses the commands too; this covers every other path. */
function personOnly(c: Ctx, what: string): void {
  if (c.actor.startsWith("agent:")) throw new ForgeSetupError(`${what} is the person's to do (ask them to run it)`);
}

type Ctx = { db: Db; home: Home; cfg: Config; actor: string };

export type ForgeView = ForgeHost & { repos: string[]; tokenSet: boolean; hookUrls: string[] };

/** Each connected host, with the repos whose PRs go to it; and github.com's repos (gh's login), and repos on no host. */
export function forgeViews(c: Ctx): { forges: ForgeView[]; github: string[]; unknown: string[]; hookPort: number } {
  const repos = listRepos(c.db).map((r) => ({ r, f: forgeRepo(r, c.cfg) }));
  const secrets = new Set(listSecrets(c.db).map((m) => m.name));
  return {
    hookPort: c.cfg.hookPort,
    forges: c.cfg.forges.map((f) => ({
      ...f,
      repos: repos
        .filter((x) => x.f?.entry && x.f.host === normalForgeHost(f.host) && (x.f.entry.user ?? null) === (f.user ?? null))
        .map((x) => x.r.name),
      tokenSet: f.secret ? secrets.has(f.secret) : f.kind === "github",
      hookUrls: f.hook && c.cfg.hookPort ? hookUrls(c.cfg.hookPort, normalForgeHost(f.host)) : [],
    })),
    github: repos.filter((x) => x.f?.kind === "github" && !x.f.entry).map((x) => x.r.name),
    unknown: repos.filter((x) => !x.f).map((x) => x.r.name),
  };
}

/** Where a host can send webhooks: this machine's network addresses (localhost for a host on this machine). */
export function hookUrls(port: number, host: string): string[] {
  const urls = hubAddresses(port).map((u) => `${u.replace(/^https:/, "http:")}/forge/hook/${host}`);
  return urls.length ? urls : [`http://127.0.0.1:${port}/forge/hook/${host}`];
}

/** The vault name a host's token goes under when it's pasted in (the UI), unless one is given. */
export const tokenName = (host: string) => `FORGE_TOKEN_${host.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

/** Connects a host: checks the entry, stores a pasted token in the vault, connects (unless told not to), saves. */
export function addForge(
  c: Ctx,
  i: { host: string; kind: ForgeKind; url?: string; secret?: string; token?: string; user?: string; owners?: string[]; test?: boolean },
): { entry: ForgeHost; who: string | null } {
  personOnly(c, "connecting a host");
  const host = normalForgeHost(i.host);
  const entry: ForgeHost = {
    host,
    kind: i.kind,
    ...(i.url ? { url: i.url.replace(/\/+$/, "") } : {}),
    ...(i.secret || i.token ? { secret: i.secret || tokenName(host) } : {}),
    ...(i.user ? { user: i.user } : {}),
    ...(i.owners?.length ? { owners: i.owners } : {}),
  };
  const why = forgeProblem(entry);
  if (why) throw new ForgeSetupError(why);
  if (entry.kind === "gitlab") throw new ForgeSetupError("GitLab merge requests aren't followed yet; its branches push without an entry");
  if (!i.token && entry.secret && !listSecrets(c.db).some((m) => m.name === entry.secret))
    throw new ForgeSetupError(
      `${entry.secret} isn't in Radar's vault: radar secret set ${entry.secret} (paste the host's API token), then add the host`,
    );
  const t = i.test === false ? null : testForge(c, entry, i.token?.trim());
  if (t && !t.ok) throw new ForgeSetupError(`couldn't connect to ${host}: ${t.why} (nothing saved)`);
  if (i.token) setSecret(c, c.actor, entry.secret as string, i.token.trim());
  const prior = c.cfg.forges.find((f) => normalForgeHost(f.host) === host && (f.user ?? null) === (entry.user ?? null));
  const next = [...c.cfg.forges.filter((f) => f !== prior), { ...entry, ...(prior?.hook ? { hook: prior.hook } : {}) }];
  patchConfig(c.home, { forges: next });
  c.cfg.forges = next;
  event(c.db, c.actor, "forge_added", null, { host, kind: entry.kind, ...(entry.user ? { user: entry.user } : {}) });
  return { entry, who: t?.ok ? t.who : null };
}

export function removeForge(c: Ctx, host: string, user?: string): number {
  personOnly(c, "removing a host");
  const h = normalForgeHost(host);
  const next = c.cfg.forges.filter((f) => !(normalForgeHost(f.host) === h && (!user || f.user === user)));
  const n = c.cfg.forges.length - next.length;
  if (!n) throw new ForgeSetupError(`${h} isn't connected (radar forge list)`);
  patchConfig(c.home, { forges: next });
  c.cfg.forges = next;
  event(c.db, c.actor, "forge_removed", null, { host: h });
  return n;
}

/** A new webhook secret for a host (shown once), and what to paste into it. */
export function hookForge(c: Ctx, host: string): { urls: string[]; secret: string; events: string; vaultName: string; port: number } {
  personOnly(c, "setting up a webhook");
  const h = normalForgeHost(host);
  const i = c.cfg.forges.findIndex((f) => normalForgeHost(f.host) === h);
  if (i < 0) throw new ForgeSetupError(`${h} isn't connected: add it first`);
  if (!c.cfg.hookPort) throw new ForgeSetupError("hookPort is 0 (webhooks off): radar patch config config --hookPort 7422");
  const entry = c.cfg.forges[i] as ForgeHost;
  const name = entry.hook ?? `FORGE_HOOK_${h.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
  const secret = newHookSecret();
  setSecret(c, c.actor, name, secret);
  const next = c.cfg.forges.map((f, j) => (j === i ? { ...f, hook: name } : f));
  patchConfig(c.home, { forges: next });
  c.cfg.forges = next;
  event(c.db, c.actor, "forge_hook_set", null, { host: h });
  return {
    urls: hookUrls(c.cfg.hookPort, h),
    secret,
    vaultName: name,
    port: c.cfg.hookPort,
    events:
      entry.kind === "github"
        ? "pull requests, pull request reviews and their comments, check runs and statuses"
        : "pull request, pull request review, pull request comment, and status (or workflow run)",
  };
}

/** Where a repo's remote resolves (ssh aliases and insteadOf applied), and whether Radar can follow its PRs (`radar
 *  doctor`). Null for a repo with no fetch remote. */
export function forgeStatus(r: Repo, cfg: Pick<Config, "forges"> = { forges: [] }): { bad: boolean; what: string } | null {
  const url = remoteUrl(r.path, r.fetch_remote);
  if (!url) return null;
  const parsed = parseRemote(url);
  const f = forgeRepoOf(url, cfg.forges);
  if (f && f.kind !== "github") {
    const hint = f.entry?.secret ? "" : ` (no token: radar forge add ${f.host} --kind ${f.kind} --secret <NAME>)`;
    return f.kind === "gitlab"
      ? {
          bad: false,
          what: `${r.fetch_remote} is ${f.slug} on GitLab (${f.host}): branches push, but Radar doesn't follow GitLab merge requests yet`,
        }
      : {
          bad: !f.entry?.secret,
          what: `${r.fetch_remote} is ${f.slug} on ${f.kind === "forgejo" ? "Forgejo" : "Gitea"} (${f.host}): Radar can open and follow its PRs${hint}`,
        };
  }
  const g = githubRepoOf(url);
  const via = parsed?.protocol === "ssh" && parsed.host && g && parsed.host !== g.host ? ` (ssh alias ${parsed.host} → ${g.host})` : "";
  if (g && g.host === "github.com") {
    const logged = githubHosts().includes("github.com");
    return logged
      ? { bad: false, what: `${r.fetch_remote} is GitHub ${g.slug}${via}: Radar can open and follow its PRs` }
      : {
          bad: r.push_on !== "never",
          what: `${r.fetch_remote} is GitHub ${g.slug}${via}, but the GitHub CLI isn't logged in (gh auth login): no PRs`,
        };
  }
  if (g)
    return {
      bad: false,
      what: `${r.fetch_remote} is ${g.slug} on GitHub Enterprise (${g.host})${via}: Radar can open and follow its PRs (the GitHub CLI is logged in there)`,
    };
  const host = parsed?.protocol === "ssh" && parsed.host ? sshHostname(parsed.host) : (parsed?.host ?? "");
  return {
    bad: false,
    what: `${r.fetch_remote} is ${host || url}${host && parsed?.host !== host ? ` (ssh alias ${parsed?.host})` : ""}, not a git host Radar knows: branches push; work lands locally or by your own PRs. If it's Forgejo, Gitea or GitLab: radar forge add ${host || "<host>"} --kind forgejo --secret <NAME>`,
  };
}
