// Which forge a repo's pull requests live on, worked out from its fetch remote the way git and ssh see it
// (src/github/remote.ts), and the hosts you've connected (`forges` in config, `radar forge add`):
//
//   - github.com needs nothing: the GitHub CLI's login. A GitHub Enterprise host gh is logged in to is GitHub too.
//   - Any other host is the kind you said it is when you connected it (forgejo, gitea, gitlab), with a token from
//     Radar's vault, sent with each request and stored nowhere else.
//   - An entry can also pick which gh account Radar uses on a GitHub host, for every repo there or only some owners'
//     (`owners`): a work account for one organisation, your own for the rest.
//
// Nothing here talks to a forge; it only decides which adapter would.

import { githubHosts, parseRemote, remoteUrl, sshHostname } from "../github/remote.ts";
import type { Config } from "../lib/config.ts";
import { FORGE_KINDS, type ForgeHost, type ForgeKind, forgeProblem } from "../lib/config-sections.ts";

// A forge entry's shape is checked when config.json loads, so it lives with the config (src/lib/config-sections.ts).
export { FORGE_KINDS, type ForgeHost, forgeProblem };

/** Where a repo's PRs live: its host and kind, `owner/name` on it (owner can be a nested GitLab group), and the entry
 *  you connected for it, if any. */
export type ForgeRepo = { host: string; kind: ForgeKind; owner: string; name: string; slug: string; entry: ForgeHost | null };

export const normalForgeHost = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/\/.*$/, "");

/** The entry for a host and owner: one naming the owner wins over one for the whole host. */
export function entryFor(forges: ForgeHost[], host: string, owner: string): ForgeHost | null {
  const on = forges.filter((f) => normalForgeHost(f.host) === host);
  return on.find((f) => f.owners?.some((o) => o.toLowerCase() === owner.toLowerCase())) ?? on.find((f) => !f.owners?.length) ?? null;
}

/** The forge repo a remote URL points at, or null when it's no forge Radar knows (a plain git server, a local path). */
export function forgeRepoOf(
  url: string,
  forges: ForgeHost[],
  o: { resolve?: (alias: string) => string; githubHosts?: () => string[] } = {},
): ForgeRepo | null {
  const r = parseRemote(url);
  if (!r || r.protocol === "file" || !r.host) return null;
  let host = r.protocol === "ssh" ? (o.resolve ?? sshHostname)(r.host) : r.host;
  if (host === "ssh.github.com") host = "github.com";
  // A web remote on another port is that host and port (a Forgejo on :3000); an ssh remote's port is ssh's, so it
  // matches the host alone (its entry's url says where the web side is).
  if (r.port && (r.protocol === "https" || r.protocol === "http") && forges.some((f) => normalForgeHost(f.host) === `${host}:${r.port}`))
    host = `${host}:${r.port}`;
  const parts = r.path
    .replace(/\.git\/?$/, "")
    .replace(/\/+$/, "")
    .split("/")
    .filter(Boolean);
  if (parts.length < 2) return null;
  const name = parts.at(-1) as string;
  const owner = parts.slice(0, -1).join("/");
  const entry = entryFor(forges, host, owner);
  const kind: ForgeKind | null =
    entry?.kind ?? (host === "github.com" || (o.githubHosts ?? githubHosts)().includes(host) ? "github" : null);
  if (!kind) return null;
  if (kind === "github" && parts.length !== 2) return null; // GitHub repos are owner/name
  return { host, kind, owner, name, slug: `${owner}/${name}`, entry };
}

/** The forge repo a Radar repo's fetch remote points at. */
export function forgeRepo(repo: { path: string; fetch_remote: string }, cfg: Pick<Config, "forges">): ForgeRepo | null {
  const url = remoteUrl(repo.path, repo.fetch_remote);
  return url ? forgeRepoOf(url, cfg.forges) : null;
}
