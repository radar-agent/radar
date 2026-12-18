// Connecting git hosts, for `radar forge` and the web UI's Git hosts page. Adding one checks its entry and its token,
// and connects to it, before anything is saved.
import type { Db } from "../data/db.ts";
import { event } from "../data/db.ts";
import { type Config, patchConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { hubAddresses } from "../machines/trust.ts";
import { listRepos, type Repo } from "../pool/repos.ts";
import { listSecrets, setSecret } from "../secrets/vault.ts";
import type { ForgeKind } from "./forge.ts";
import { newHookSecret } from "./hooks.ts";
import { type ForgeHost, forgeProblem, forgeRepo, forgeRepoOf, normalForgeHost } from "./hosts.ts";
import { ADAPTERS, forgeAdapter } from "./registry.ts";
import { parseRemote, remoteUrl, sshHostname } from "./remote.ts";
import { testForge } from "./router.ts";

export class ForgeSetupError extends Error {
  override name = "ForgeSetupError";
}

/** Connecting a host, its webhook and their secrets is the person's: an agent that could would hold the credential.
 *  The policy refuses the commands too; this covers every other path. */
function personOnly(c: Ctx, what: string): void {
  if (c.actor.startsWith("agent:")) throw new ForgeSetupError(`${what} is the person's to do (ask them to run it)`);
}

type Ctx = { db: Db; home: Home; cfg: Config; actor: string };

export type ForgeView = ForgeHost & { repos: string[]; tokenSet: boolean; hookUrls: string[] };
/** A kind of host as the Git hosts page offers it: what it's called, how it's reached, whether PRs are followed. */
export type ForgeKindView = {
  kind: ForgeKind;
  label: string;
  auth: "token" | "login";
  follows: boolean;
  /** A host that is this kind with no entry (github.com), as a placeholder. */
  example: string | null;
  setup: string;
  hookNote: string;
};

export const forgeKinds = (): ForgeKindView[] =>
  ADAPTERS.flatMap((a) =>
    a.kinds.map((kind) => ({
      kind,
      label: a.label(kind),
      auth: a.auth,
      follows: a.follows,
      example: Object.values(a.publicHosts ?? {})[0] ?? null,
      setup: a.setup ?? "",
      hookNote: a.hookNote ?? "",
    })),
  );

/** Each connected host, with the repos whose PRs go to it; repos on a host known without an entry (github.com, through
 *  gh's login); repos on no host; and the kinds of host there are. */
export function forgeViews(c: Ctx): {
  forges: ForgeView[];
  github: string[];
  unknown: string[];
  hookPort: number;
  kinds: ForgeKindView[];
} {
  const repos = listRepos(c.db).map((r) => ({ r, f: forgeRepo(r, c.cfg) }));
  const secrets = new Set(listSecrets(c.db).map((m) => m.name));
  return {
    hookPort: c.cfg.hookPort,
    forges: c.cfg.forges.map((f) => ({
      ...f,
      repos: repos
        .filter((x) => x.f?.entry && x.f.host === normalForgeHost(f.host) && (x.f.entry.user ?? null) === (f.user ?? null))
        .map((x) => x.r.name),
      tokenSet: f.secret ? secrets.has(f.secret) : forgeAdapter(f.kind).auth === "login",
      hookUrls: f.hook && c.cfg.hookPort ? hookUrls(c.cfg.hookPort, normalForgeHost(f.host)) : [],
    })),
    github: repos.filter((x) => x.f && !x.f.entry).map((x) => x.r.name),
    unknown: repos.filter((x) => !x.f).map((x) => x.r.name),
    kinds: forgeKinds(),
  };
}

/** Where a host can send webhooks: this machine's network addresses (localhost for a host on this machine). */
export const hookUrls = (port: number, host: string): string[] => hookBases(port).map((u) => `${u}/forge/hook/${host}`);

/** Where this machine's webhook listener can be reached: each of the hub's addresses, or this machine's own. */
export function hookBases(port: number): string[] {
  const urls = hubAddresses(port).map((u) => u.replace(/^https:/, "http:"));
  return urls.length ? urls : [`http://127.0.0.1:${port}`];
}

/** The vault name a host's token goes under when it's pasted in (the UI), unless one is given. */
export const tokenName = (host: string) => `FORGE_TOKEN_${host.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

/** Checks the entry, stores a pasted token in the vault, connects (unless `test: false`), then saves. */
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
  const adapter = forgeAdapter(entry.kind);
  if (!adapter.follows)
    throw new ForgeSetupError(`${adapter.label(entry.kind)} pull requests aren't followed yet; its branches push without an entry`);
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
    events: forgeAdapter(entry.kind).hookEvents,
  };
}

/** Where a repo's remote resolves (ssh aliases and insteadOf applied), and whether Radar can follow its PRs (`radar
 *  doctor`). Null for a repo with no fetch remote. */
export function forgeStatus(r: Repo, cfg: Pick<Config, "forges"> = { forges: [] }): { bad: boolean; what: string } | null {
  const url = remoteUrl(r.path, r.fetch_remote);
  if (!url) return null;
  const parsed = parseRemote(url);
  const f = forgeRepoOf(url, cfg.forges);
  const alias = parsed?.protocol === "ssh" && parsed.host ? parsed.host : null;
  if (f) {
    const a = forgeAdapter(f.kind);
    const on = `${r.fetch_remote} is ${f.slug} on ${a.label(f.kind)} (${f.host})${alias && alias !== f.host ? ` (ssh alias ${alias} → ${f.host})` : ""}`;
    if (!a.follows) return { bad: false, what: `${on}: branches push, but Radar doesn't follow its pull requests yet` };
    if (a.auth === "token" && !f.entry?.secret)
      return { bad: true, what: `${on}: no token, so no PRs (radar forge add ${f.host} --kind ${f.kind} --secret <NAME>)` };
    const problem = a.problem?.(f.host, f.entry);
    if (problem) return { bad: r.push_on !== "never", what: `${on}, but ${problem}: no PRs` };
    return { bad: false, what: `${on}: Radar can open and follow its PRs` };
  }
  const host = alias ? sshHostname(alias) : (parsed?.host ?? "");
  const tokens = ADAPTERS.filter((a) => a.auth === "token").flatMap((a) => a.kinds.map((k) => a.label(k)));
  return {
    bad: false,
    what: `${r.fetch_remote} is ${host || url}${host && alias && alias !== host ? ` (ssh alias ${alias})` : ""}, not a git host Radar knows: branches push; work lands locally or by your own PRs. If it's ${tokens.join(", ")}: radar forge add ${host || "<host>"} --kind <kind> --secret <NAME>`,
  };
}
