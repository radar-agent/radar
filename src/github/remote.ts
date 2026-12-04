// Where a repo's remote really points, the way git and ssh see it: not a regex over the URL text.
//
//   1. The URL git uses: `git remote get-url` applies your `url.<base>.insteadOf` rewrites.
//   2. Its form: an scp-like `[user@]host:path`, `ssh://`, `git://`, `http(s)://`, or a local path.
//   3. For ssh, the real host: `ssh -G <host>` applies your ~/.ssh/config, so a profile alias
//      (`github.com-personal` with `HostName github.com`) resolves to the host it names. Git uses the same config, which
//      is why a URL like `git@github.com-personal:org/repo.git` works for git while looking odd as text.
//   4. Whether that host is GitHub: github.com, or any host the GitHub CLI is logged in to (GitHub Enterprise).
//
// Nothing here prints or reads a credential: ssh -G prints configuration, and gh's host list is read from
// `gh auth status --json hosts` without tokens.
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";

export type Remote = { url: string; host: string; port: number | null; path: string; protocol: "ssh" | "https" | "http" | "git" | "file" };

/** Parses a git URL into host and path. Null for something that isn't a URL git would take for a remote host. */
export function parseRemote(url: string): Remote | null {
  const u = url.trim();
  if (!u) return null;
  if (/^(\/|\.\.?\/|file:\/\/)/.test(u)) return { url: u, host: "", port: null, path: u.replace(/^file:\/\//, ""), protocol: "file" };
  const proto = /^([a-z][a-z0-9+.-]*):\/\//i.exec(u)?.[1]?.toLowerCase();
  if (proto) {
    let parsed: URL;
    try {
      parsed = new URL(u.replace(/^git\+ssh:/i, "ssh:").replace(/^ssh\+git:/i, "ssh:"));
    } catch {
      return null;
    }
    const protocol = (["ssh", "git+ssh", "ssh+git"].includes(proto) ? "ssh" : proto) as Remote["protocol"];
    if (!["ssh", "https", "http", "git"].includes(protocol)) return null;
    // ssh://host/~user/repo and ssh://host:/path: git keeps the path as written after the host.
    return {
      url: u,
      host: parsed.hostname.toLowerCase(),
      port: parsed.port ? Number(parsed.port) : null,
      path: decodeURIComponent(parsed.pathname).replace(/^\/+/, ""),
      protocol,
    };
  }
  // scp-like: [user@]host:path, where host has no slash before the colon (git's own rule).
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/.exec(u);
  if (scp)
    return { url: u, host: (scp[1] as string).toLowerCase(), port: null, path: (scp[2] as string).replace(/^\/+/, ""), protocol: "ssh" };
  return null;
}

const sshHosts = new Map<string, string>();
/** The host an ssh alias stands for (`ssh -G` reads ~/.ssh/config exactly as git's ssh does). Cached per process. */
export function sshHostname(alias: string): string {
  if (!sshHosts.has(alias)) {
    const r = run("ssh", ["-G", "--", alias], { timeoutMs: 10_000, input: "" });
    const h = r.ok ? /^hostname\s+(\S+)$/m.exec(r.stdout)?.[1] : undefined;
    sshHosts.set(alias, (h ?? alias).toLowerCase());
  }
  return sshHosts.get(alias) as string;
}

/** The URL git really uses for a remote (insteadOf applied), or null when there's no such remote. */
export function remoteUrl(repoPath: string, remote: string): string | null {
  const r = run("git", ["-C", repoPath, "remote", "get-url", remote], { timeoutMs: 10_000 });
  return r.ok ? r.stdout.trim() || null : null;
}

let ghHosts: { at: number; hosts: string[] } | null = null;
/** Hosts the GitHub CLI is logged in to (github.com, GitHub Enterprise servers). Cached for a minute. */
export function githubHosts(): string[] {
  if (ghHosts && nowMs() - ghHosts.at < 60_000) return ghHosts.hosts;
  const r = run("gh", ["auth", "status", "--json", "hosts"], { timeoutMs: 15_000, input: "" });
  let hosts: string[] = [];
  try {
    hosts = Object.keys((JSON.parse(r.stdout) as { hosts?: Record<string, unknown> }).hosts ?? {}).map((h) => h.toLowerCase());
  } catch {}
  ghHosts = { at: nowMs(), hosts };
  return hosts;
}

export type GitHubRepo = { host: string; owner: string; name: string; slug: string };

/** The GitHub repo a remote URL points at, or null when it isn't on GitHub. `knownHosts`: hosts that count as GitHub
 *  besides github.com (by default, the ones gh is logged in to). */
export function githubRepoOf(url: string, o: { resolve?: (alias: string) => string; knownHosts?: () => string[] } = {}): GitHubRepo | null {
  const r = parseRemote(url);
  if (!r || r.protocol === "file" || !r.host) return null;
  const host = r.protocol === "ssh" ? (o.resolve ?? sshHostname)(r.host) : r.host;
  const github = host === "github.com" || host === "ssh.github.com" || (o.knownHosts ?? githubHosts)().includes(host);
  if (!github) return null;
  const parts = r.path
    .replace(/\.git\/?$/, "")
    .replace(/\/+$/, "")
    .split("/")
    .filter(Boolean);
  if (parts.length !== 2) return null; // GitHub repos are owner/name
  const [owner, name] = parts as [string, string];
  return { host: host === "ssh.github.com" ? "github.com" : host, owner, name, slug: `${owner}/${name}` };
}
