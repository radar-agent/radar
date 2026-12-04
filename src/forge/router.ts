// One Forge in front of all of them: each repo's calls go to the forge its remote points at (src/forge/hosts.ts), and
// a poll asks each forge only about its own repos, then merges what they say. The PR follower talks to this and never
// learns which forge a PR is on.
//
// Ids: a forge's own ids (a PR's, a thread's) go out with the forge's key in front (`git.home.lan@<id>`), so an action
// on one comes back to the right forge. github.com's default account keeps its ids as they are, so PRs Radar already
// follows keep working.

import type { Db } from "../data/db.ts";
import { GhCli, GITHUB_CAPS } from "../github/github.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { iso, nowMs } from "../lib/time.ts";
import { listRepos } from "../pool/repos.ts";
import { readSecret } from "../secrets/vault.ts";
import { type Check, type Forge, ForgeError, type PollResult, type PrRef, type PrSnap, prKey } from "./forge.ts";
import { GiteaForge } from "./gitea.ts";
import { type ForgeHost, type ForgeRepo, forgeRepo, normalForgeHost } from "./hosts.ts";
import { outbound } from "./outbound.ts";

type Route = { key: string; forge: Forge };

export class ForgeRouter implements Forge {
  readonly kind = "github" as const;
  readonly host = "github.com";
  readonly caps = GITHUB_CAPS;
  private routes = new Map<string, Route>();
  private byKey = new Map<string, Route>();
  private readonly fallback: Route;
  private readonly load: () => ForgeRepo[];
  private readonly make: (r: ForgeRepo) => Forge;

  /** `load`: where each of your repos' PRs live (read again before each poll); `make`: the adapter for one. */
  constructor(load: () => ForgeRepo[], make: (r: ForgeRepo) => Forge, fallback: Forge = new GhCli()) {
    this.load = load;
    this.make = make;
    this.fallback = { key: "", forge: fallback };
    this.refresh();
  }

  /** Re-reads which forge each repo is on (a repo added, a host connected). */
  refresh(): void {
    this.routes.clear();
    for (const r of this.load()) {
      const key = r.host === "github.com" && !r.entry?.user ? "" : `${r.host}${r.entry?.user ? `~${r.entry.user}` : ""}`;
      let route = this.byKey.get(key);
      if (!route) {
        route = key ? { key, forge: this.make(r) } : this.fallback;
        this.byKey.set(key, route);
      }
      this.routes.set(r.slug.toLowerCase(), route);
    }
  }

  /** The forge a repo's PRs are on; github.com for one Radar doesn't know (a PR adopted from elsewhere). */
  forRepo(owner: string, name: string): Forge {
    return this.route(`${owner}/${name}`).forge;
  }

  private route(slug: string): Route {
    return this.routes.get(slug.toLowerCase()) ?? this.fallback;
  }
  private wrap(key: string, id: string): string {
    return key ? `${key}@${id}` : id;
  }
  private unwrap(id: string): { forge: Forge; id: string } {
    const at = id.indexOf("@");
    const r = at > 0 ? this.byKey.get(id.slice(0, at)) : undefined;
    return r ? { forge: r.forge, id: id.slice(at + 1) } : { forge: this.fallback.forge, id };
  }
  private wrapSnap<T extends PrSnap>(key: string, s: T): T {
    if (!key) return s;
    return { ...s, id: this.wrap(key, s.id), threads: s.threads.map((t) => ({ ...t, id: this.wrap(key, t.id) })) };
  }
  private group<T>(items: T[], slugOf: (t: T) => string): Map<Route, T[]> {
    const out = new Map<Route, T[]>();
    for (const t of items) {
      const r = this.route(slugOf(t));
      out.set(r, [...(out.get(r) ?? []), t]);
    }
    return out;
  }

  poll(q: { repos: string[]; tracked: PrRef[] }): PollResult {
    this.refresh();
    const routes = new Set<Route>([
      ...this.group(q.repos, (s) => s).keys(),
      ...this.group(q.tracked, (t) => `${t.owner}/${t.name}`).keys(),
    ]);
    const repos = this.group(q.repos, (s) => s);
    const tracked = this.group(q.tracked, (t) => `${t.owner}/${t.name}`);
    const out: PollResult = {
      viewer: "",
      rate: { remaining: 5000, limit: 5000, resetAt: iso(nowMs() + 3_600_000), cost: 0 },
      ours: [],
      reviewRequests: [],
      tracked: new Map(),
      errors: [],
    };
    let read = 0;
    let first: Error | null = null;
    for (const r of routes) {
      let p: PollResult;
      try {
        p = r.forge.poll({ repos: repos.get(r) ?? [], tracked: tracked.get(r) ?? [] });
      } catch (e) {
        first ??= e as Error;
        out.errors?.push(`${r.forge.host}: ${(e as Error).message}`);
        continue;
      }
      read++;
      if (!out.viewer || r === this.fallback) out.viewer = p.viewer;
      // The budget that matters is the tightest one: GitHub's is per hour; other forges report none.
      if (r.forge.kind === "github" && p.rate.remaining < out.rate.remaining) out.rate = p.rate;
      out.ours.push(...p.ours.map((s) => this.wrapSnap(r.key, s)));
      // Review requests from someone else (each forge has its own idea of who you are).
      out.reviewRequests.push(...p.reviewRequests.filter((s) => s.author !== p.viewer).map((s) => this.wrapSnap(r.key, s)));
      for (const [k, s] of p.tracked) out.tracked.set(k, this.wrapSnap(r.key, s));
    }
    if (!read && first) throw first;
    return out;
  }

  mergeability(prs: PrRef[]): Map<string, { mergeable: string; mergeState: string }> {
    const out = new Map<string, { mergeable: string; mergeState: string }>();
    for (const [r, list] of this.group(prs, (p) => `${p.owner}/${p.name}`)) for (const [k, v] of r.forge.mergeability(list)) out.set(k, v);
    return out;
  }

  details(prs: PrRef[]): PrSnap[] {
    return [...this.group(prs, (p) => `${p.owner}/${p.name}`)].flatMap(([r, list]) =>
      r.forge.details(list).map((s) => this.wrapSnap(r.key, s)),
    );
  }

  reply(threadId: string, body: string): void {
    outbound({ "the reply": body });
    const u = this.unwrap(threadId);
    u.forge.reply(u.id, body);
  }
  resolve(threadId: string): void {
    const u = this.unwrap(threadId);
    u.forge.resolve(u.id);
  }
  comment(prId: string, body: string): void {
    outbound({ "the comment": body });
    const u = this.unwrap(prId);
    u.forge.comment(u.id, body);
  }
  review(prId: string, r: Parameters<Forge["review"]>[1]): string {
    outbound({ "the review": r.body, ...Object.fromEntries(r.comments.map((c) => [`its comment on ${c.path}:${c.line}`, c.body])) });
    const u = this.unwrap(prId);
    return u.forge.review(u.id, r);
  }
  rerunFailed(pr: PrRef, failed: Check[]): string[] {
    return this.forRepo(pr.owner, pr.name).rerunFailed(pr, failed);
  }
  label(pr: PrRef, o: { add: string[]; remove: string[] }): void {
    this.forRepo(pr.owner, pr.name).label(pr, o);
  }
  repoForPr(owner: string, name: string, head: string) {
    const r = this.route(`${owner}/${name}`);
    const got = r.forge.repoForPr(owner, name, head);
    return { ...got, id: this.wrap(r.key, got.id) };
  }
  openPr(o: Parameters<Forge["openPr"]>[0]) {
    outbound({ "the PR's title": o.title, "the PR's body": o.body, "its branch name": o.head });
    const u = this.unwrap(o.repositoryId);
    const key = this.keyOf(u.forge);
    const pr = u.forge.openPr({ ...o, repositoryId: u.id });
    return { ...pr, id: this.wrap(key, pr.id) };
  }
  closePr(prId: string): void {
    const u = this.unwrap(prId);
    u.forge.closePr(u.id);
  }
  readyPr(prId: string): void {
    const u = this.unwrap(prId);
    u.forge.readyPr(u.id);
  }
  editPr(prId: string, o: { title?: string; body?: string }): void {
    // Only what's being rewritten: an old PR keeps whatever it already says until something rewrites it.
    outbound({ "the PR's new title": o.title, "the PR's new body": o.body });
    const u = this.unwrap(prId);
    u.forge.editPr(u.id, o);
  }
  private keyOf(f: Forge): string {
    for (const [k, r] of this.byKey) if (r.forge === f) return k;
    return "";
  }
}

/** The adapter for one forge repo's host. */
export function makeForge(c: { home: Home; db: Db }, r: ForgeRepo): Forge {
  if (r.kind === "github") return new GhCli({ host: r.host, user: r.entry?.user ?? null });
  const secret = r.entry?.secret;
  const token = secret ? readSecret(c, secret) : { value: null, why: "no token set" };
  if (!token.value)
    throw new ForgeError(
      `${r.host}: Radar has no token for it (${token.why ?? "none"}): radar forge add ${r.host} --kind ${r.kind} --secret <NAME>`,
    );
  if (r.kind === "forgejo" || r.kind === "gitea")
    return new GiteaForge({ host: r.host, url: r.entry?.url, token: token.value, kind: r.kind });
  throw new ForgeError(`${r.host}: Radar doesn't follow ${r.kind} pull requests yet (its branches still push)`);
}

/** Whether Radar can reach a host with its entry, and as whom (`radar forge add` and `test`, the Git hosts page). */
export function testForge(
  c: { home: Home; db: Db },
  entry: ForgeHost,
  pasted?: string,
): { ok: true; who: string } | { ok: false; why: string } {
  try {
    if (entry.kind === "github") {
      const env: NodeJS.ProcessEnv = { ...process.env, GH_HOST: normalForgeHost(entry.host) };
      if (entry.user) {
        const t = run("gh", ["auth", "token", "-u", entry.user, "-h", normalForgeHost(entry.host)], { timeoutMs: 15_000, input: "" });
        if (!t.ok) return { ok: false, why: `gh has no login for ${entry.user} on ${entry.host} (gh auth login -h ${entry.host})` };
        env[normalForgeHost(entry.host) === "github.com" ? "GH_TOKEN" : "GH_ENTERPRISE_TOKEN"] = t.stdout.trim();
      }
      const r = run("gh", ["api", "user", "-q", ".login"], { timeoutMs: 20_000, env, input: "" });
      return r.ok ? { ok: true, who: r.stdout.trim() } : { ok: false, why: r.stderr.trim().split("\n")[0] || "gh couldn't reach it" };
    }
    if (entry.kind === "gitlab") return { ok: false, why: "GitLab merge requests aren't followed yet" };
    // A token pasted in (the Git hosts page) is tried before it's stored, so a wrong one never reaches the vault.
    const token = pasted
      ? { value: pasted, why: undefined }
      : entry.secret
        ? readSecret(c, entry.secret)
        : { value: null, why: "no secret named" };
    if (!token.value) return { ok: false, why: token.why ?? "no token" };
    return {
      ok: true,
      who: new GiteaForge({ host: normalForgeHost(entry.host), url: entry.url, token: token.value, kind: entry.kind }).who(),
    };
  } catch (e) {
    return { ok: false, why: (e as Error).message };
  }
}

/** The forge Radar talks to for your repos: every connected host, each repo to its own. */
export function forgeFor(c: { db: Db; home: Home; cfg: Pick<Config, "forges"> }): ForgeRouter {
  const broken = new Map<string, Forge>();
  return new ForgeRouter(
    () =>
      listRepos(c.db)
        .map((r) => forgeRepo(r, c.cfg))
        .filter((r): r is ForgeRepo => r !== null),
    (r) => {
      try {
        return makeForge(c, r);
      } catch (e) {
        // A host Radar can't talk to yet (no token): its calls fail with why, and the other hosts carry on.
        const f = broken.get(r.host) ?? unreachable(r.host, (e as Error).message);
        broken.set(r.host, f);
        return f;
      }
    },
  );
}

/** A forge every call to which fails with `why`. */
function unreachable(host: string, why: string): Forge {
  const fail = (): never => {
    throw new ForgeError(why);
  };
  return {
    kind: "gitea",
    host,
    caps: { replyInThread: false, resolveThread: "marker", rerunFailed: false, draft: "title-prefix", reviewRequests: false },
    poll: fail,
    mergeability: fail,
    details: fail,
    reply: fail,
    resolve: fail,
    comment: fail,
    review: fail,
    rerunFailed: fail,
    label: fail,
    repoForPr: fail,
    openPr: fail,
    closePr: fail,
    readyPr: fail,
    editPr: fail,
  };
}

export { prKey };
