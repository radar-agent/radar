// Which forge a repo's pull requests live on, worked out from its fetch remote the way git and ssh see it
// (src/forge/remote.ts), and the hosts you've connected (`forges` in config, `radar forge add`):
//
//   - A host you connected is the kind you said it is. A `token` adapter's entry names the token in Radar's vault,
//     sent with each request and stored nowhere else; a `login` adapter's can pick one of its CLI's accounts
//     (`user`), for every repo there or only some owners' (`owners`): a work account for one organisation.
//   - A host with no entry is a forge only when an adapter knows it unasked (github.com, or a GitHub Enterprise host
//     the GitHub CLI is logged in to: src/forge/registry.ts, publicForge).
//
// Nothing here talks to a forge; it only decides which adapter would.

import type { Config } from "../lib/config.ts";
import { FORGE_KINDS, type ForgeHost, type ForgeKind, forgeProblem as shapeProblem } from "../lib/config-sections.ts";
import type { ForgeAdapter } from "./adapter.ts";
import { ADAPTERS, forgeAdapter, publicForge } from "./registry.ts";
import { parseRemote, remoteUrl, sshHostname } from "./remote.ts";

export { FORGE_KINDS, type ForgeHost };

/** What's wrong with a forge entry, or null: its shape (checked when config.json loads, src/lib/config-sections.ts),
 *  then what its adapter needs (a token's vault name; an account only where there's a CLI login to pick it from). */
export function forgeProblem(f: unknown): string | null {
  const shape = shapeProblem(f);
  if (shape) return shape;
  const x = f as ForgeHost;
  const a = forgeAdapter(x.kind);
  if (a.auth === "token" && !x.secret)
    return `${x.host}: a ${a.label(x.kind)} host needs secret, the vault name of its API token (radar forge add)`;
  if (x.user !== undefined && a.auth !== "login") {
    const logins = ADAPTERS.filter((y) => y.auth === "login").map((y) => y.label(y.kinds[0] as ForgeKind));
    return `user (an account of a CLI's own login) is only for ${logins.join(" or ")} hosts`;
  }
  return null;
}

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
  o: { resolve?: (alias: string) => string; knownHosts?: (a: ForgeAdapter) => string[] } = {},
): ForgeRepo | null {
  const r = parseRemote(url);
  if (!r || r.protocol === "file" || !r.host) return null;
  let host = r.protocol === "ssh" ? (o.resolve ?? sshHostname)(r.host) : r.host;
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
  let entry = entryFor(forges, host, owner);
  let kind: ForgeKind | null = entry?.kind ?? null;
  if (!kind) {
    const pub = publicForge(host, o.knownHosts);
    if (!pub) return null;
    ({ kind, host } = pub);
    entry = entryFor(forges, host, owner); // ssh.github.com is github.com, and so is its entry
    kind = entry?.kind ?? kind;
  }
  if (!forgeAdapter(kind).nested && parts.length !== 2) return null; // owner/name, no groups
  return { host, kind, owner, name, slug: `${owner}/${name}`, entry };
}

/** The forge repo a Radar repo's fetch remote points at. */
export function forgeRepo(repo: { path: string; fetch_remote: string }, cfg: Pick<Config, "forges">): ForgeRepo | null {
  const url = remoteUrl(repo.path, repo.fetch_remote);
  return url ? forgeRepoOf(url, cfg.forges) : null;
}
