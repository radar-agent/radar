// One Forge in front of all of them: each repo's calls go to the forge its remote points at (src/forge/hosts.ts), and
// a poll asks each forge only about its own repos, then merges what they say.
//
// Ids: a forge's own ids (a PR's, a thread's) go out with the forge's key in front (`git.home.lan@<id>`), so an action
// on one comes back to the right forge. The default forge's default account keeps its ids bare, matching the ids
// already stored for the PRs Radar follows.

import type { Db } from "../data/db.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { unwrapProse } from "../lib/prose.ts";
import { iso, nowMs } from "../lib/time.ts";
import { listRepos } from "../pool/repos.ts";
import { readSecret } from "../secrets/vault.ts";
import {
  type Check,
  type Forge,
  ForgeError,
  type MergeBuild,
  type OthersPr,
  type PollResult,
  type PrRef,
  type PrSnap,
  prKey,
} from "./forge.ts";
import { type ForgeHost, type ForgeRepo, forgeRepo, normalForgeHost } from "./hosts.ts";
import { outbound } from "./outbound.ts";
import { defaultForge, forgeAdapter, publicForge } from "./registry.ts";

type Route = { key: string; forge: Forge };

export class ForgeRouter implements Forge {
  private routes = new Map<string, Route>();
  private byKey = new Map<string, Route>();
  private readonly fallback: Route;
  private readonly load: () => ForgeRepo[];
  private readonly make: (r: ForgeRepo) => Forge;

  /** `load`: where each of your repos' PRs live (read again before each poll); `make`: the adapter for one. */
  constructor(load: () => ForgeRepo[], make: (r: ForgeRepo) => Forge, fallback: Forge = defaultForge()) {
    this.load = load;
    this.make = make;
    this.fallback = { key: "", forge: fallback };
    this.refresh();
  }

  // As one Forge, the router reports its default one.
  get kind() {
    return this.fallback.forge.kind;
  }
  get host() {
    return this.fallback.forge.host;
  }
  get caps() {
    return this.fallback.forge.caps;
  }

  /** Re-reads which forge each repo is on (a repo added, a host connected). */
  refresh(): void {
    this.routes.clear();
    for (const r of this.load()) {
      const key = r.host === this.fallback.forge.host && !r.entry?.user ? "" : `${r.host}${r.entry?.user ? `~${r.entry.user}` : ""}`;
      let route = this.byKey.get(key);
      if (!route) {
        route = key ? { key, forge: this.make(r) } : this.fallback;
        this.byKey.set(key, route);
      }
      this.routes.set(r.slug.toLowerCase(), route);
    }
  }

  /** The forge a repo's PRs are on; the default forge for one Radar doesn't know (a PR adopted from elsewhere). */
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
      // The budget that matters is the tightest real one (GitHub's hourly points); a forge with none reports none.
      if (forgeAdapter(r.forge.kind).rateLimited && p.rate.remaining < out.rate.remaining) out.rate = p.rate;
      out.ours.push(...p.ours.map((s) => this.wrapSnap(r.key, s)));
      // Each forge has its own viewer: drop review requests on PRs that viewer wrote.
      out.reviewRequests.push(...p.reviewRequests.filter((s) => s.author !== p.viewer).map((s) => this.wrapSnap(r.key, s)));
      for (const [k, s] of p.tracked) out.tracked.set(k, this.wrapSnap(r.key, s));
    }
    if (!read && first) throw first;
    return out;
  }

  mergeability(prs: PrRef[]): Map<string, { mergeable: string; mergeState: string; queued?: boolean }> {
    const out = new Map<string, { mergeable: string; mergeState: string; queued?: boolean }>();
    for (const [r, list] of this.group(prs, (p) => `${p.owner}/${p.name}`)) for (const [k, v] of r.forge.mergeability(list)) out.set(k, v);
    return out;
  }

  details(prs: PrRef[]): PrSnap[] {
    return [...this.group(prs, (p) => `${p.owner}/${p.name}`)].flatMap(([r, list]) =>
      r.forge.details(list).map((s) => this.wrapSnap(r.key, s)),
    );
  }

  // Every body a forge is sent keeps one line per paragraph (unwrapProse): the host's page wraps it.
  reply(threadId: string, body: string): void {
    outbound({ "the reply": body });
    const u = this.unwrap(threadId);
    u.forge.reply(u.id, unwrapProse(body));
  }
  resolve(threadId: string): void {
    const u = this.unwrap(threadId);
    u.forge.resolve(u.id);
  }
  comment(prId: string, body: string): void {
    outbound({ "the comment": body });
    const u = this.unwrap(prId);
    u.forge.comment(u.id, unwrapProse(body));
  }
  review(prId: string, r: Parameters<Forge["review"]>[1]): string {
    outbound({ "the review": r.body, ...Object.fromEntries(r.comments.map((c) => [`its comment on ${c.path}:${c.line}`, c.body])) });
    const u = this.unwrap(prId);
    return u.forge.review(u.id, {
      ...r,
      body: unwrapProse(r.body),
      comments: r.comments.map((c) => ({ ...c, body: unwrapProse(c.body) })),
    });
  }
  prState(pr: PrRef): PrSnap["state"] | null {
    return this.forRepo(pr.owner, pr.name).prState(pr);
  }
  mergeBuild(pr: PrRef): MergeBuild | null {
    return this.forRepo(pr.owner, pr.name).mergeBuild(pr);
  }
  rerunFailed(pr: PrRef, failed: Check[], beyondSha?: string): string[] {
    return this.forRepo(pr.owner, pr.name).rerunFailed(pr, failed, beyondSha);
  }
  /** Through the PR's own forge; one that can't re-request a review says so. */
  requestReview(pr: PrRef, logins: string[]): void {
    const f = this.forRepo(pr.owner, pr.name);
    if (!f.requestReview) throw new ForgeError(`${f.host} can't re-request a review from Radar`);
    f.requestReview(pr, logins);
  }
  /** Every forge's that can say; one that can't be read leaves the others' results, and when none could, its error is
   *  thrown. */
  othersPrs(repos: string[], o: { since?: string } = {}): OthersPr[] {
    this.refresh();
    const out: OthersPr[] = [];
    let read = 0;
    let first: Error | null = null;
    for (const [r, slugs] of this.group(repos, (s) => s)) {
      if (!r.forge.othersPrs) continue;
      try {
        out.push(...r.forge.othersPrs(slugs, o));
        read++;
      } catch (e) {
        first ??= e as Error;
      }
    }
    if (!read && first) throw first;
    return out;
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
    const pr = u.forge.openPr({ ...o, body: unwrapProse(o.body), repositoryId: u.id });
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
    // Checks only the fields being rewritten.
    outbound({ "the PR's new title": o.title, "the PR's new body": o.body });
    const u = this.unwrap(prId);
    u.forge.editPr(u.id, o.body === undefined ? o : { ...o, body: unwrapProse(o.body) });
  }
  attach(repo: { owner: string; name: string }, file: { name: string; bytes: Buffer }): string {
    return this.forRepo(repo.owner, repo.name).attach(repo, file);
  }
  private keyOf(f: Forge): string {
    for (const [k, r] of this.byKey) if (r.forge === f) return k;
    return "";
  }
}

/** The token a host's entry names, from Radar's vault, when its adapter is reached by token. */
function tokenOf(c: { home: Home; db: Db }, entry: { secret?: string } | null, pasted?: string): { value: string | null; why?: string } {
  if (pasted) return { value: pasted };
  if (!entry?.secret) return { value: null, why: "no token set" };
  const t = readSecret(c, entry.secret);
  return { value: t.value, why: t.why ?? undefined };
}

export function makeForge(c: { home: Home; db: Db }, r: ForgeRepo): Forge {
  const a = forgeAdapter(r.kind);
  if (!a.follows) return a.connect({ kind: r.kind, host: r.host });
  let token: string | undefined;
  if (a.auth === "token") {
    const t = tokenOf(c, r.entry);
    if (!t.value)
      throw new ForgeError(
        `${r.host}: Radar has no token for it (${t.why ?? "none"}): radar forge add ${r.host} --kind ${r.kind} --secret <NAME>`,
      );
    token = t.value;
  }
  return a.connect({ kind: r.kind, host: r.host, url: r.entry?.url, user: r.entry?.user, token });
}

/** Whether Radar can reach a host with its entry, and as whom. A `pasted` token is tried before it's stored, so a wrong
 *  one never reaches the vault. */
export function testForge(
  c: { home: Home; db: Db },
  entry: ForgeHost,
  pasted?: string,
): { ok: true; who: string } | { ok: false; why: string } {
  try {
    const a = forgeAdapter(entry.kind);
    const host = normalForgeHost(entry.host);
    if (!a.follows) return { ok: false, why: `Radar doesn't follow ${a.label(entry.kind)} pull requests yet` };
    let token: string | undefined;
    if (a.auth === "token") {
      const t = tokenOf(c, entry, pasted);
      if (!t.value) return { ok: false, why: t.why ?? "no token" };
      token = t.value;
    }
    return { ok: true, who: a.who({ kind: entry.kind, host, url: entry.url, user: entry.user, token }) };
  } catch (e) {
    return { ok: false, why: (e as Error).message };
  }
}

/** The entry `radar forge test` tries for a host: the one you connected, or the host an adapter knows unasked. */
export function entryToTest(forges: ForgeHost[], host: string, user?: string): ForgeHost | null {
  const h = normalForgeHost(host);
  const own = forges.find((f) => normalForgeHost(f.host) === h && (!user || f.user === user));
  if (own) return own;
  const pub = publicForge(h);
  return pub ? { host: pub.host, kind: pub.kind, ...(user ? { user } : {}) } : null;
}

/** The forge Radar talks to for your repos: each repo routed to its own host. */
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
        const f = broken.get(r.host) ?? unreachable(r, (e as Error).message);
        broken.set(r.host, f);
        return f;
      }
    },
  );
}

/** A forge every call to which fails with `why`. */
function unreachable(r: { kind: ForgeRepo["kind"]; host: string }, why: string): Forge {
  const fail = (): never => {
    throw new ForgeError(why);
  };
  return {
    kind: r.kind,
    host: r.host,
    caps: { replyInThread: false, resolveThread: "marker", rerunFailed: false, draft: "title-prefix", reviewRequests: false },
    poll: fail,
    mergeability: fail,
    details: fail,
    prState: fail,
    mergeBuild: fail,
    reply: fail,
    resolve: fail,
    comment: fail,
    review: fail,
    rerunFailed: fail,
    requestReview: fail,
    othersPrs: fail,
    label: fail,
    repoForPr: fail,
    openPr: fail,
    closePr: fail,
    readyPr: fail,
    editPr: fail,
    attach: fail,
  };
}

export { prKey };
