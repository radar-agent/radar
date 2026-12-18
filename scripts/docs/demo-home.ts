// A demo Radar home for the docs' screenshots: a busy week of one person's operation, built through Radar's own
// functions, so every page reads it the way it reads a real home. Times are relative to now: run it just before
// taking screenshots.
//
//   RADAR_HOME=<an empty scratch dir> node scripts/docs/demo-home.ts
//
// Then, with RADAR_HOME on the same command line: RADAR_HOME=<dir> RADAR_UI_TOKEN=demo node bin/radar.js ui --port 7431
// It never starts the conductor, the lead or an agent, and it refuses ~/.radar or a home that already has a database.
// `pnpm --dir site screenshots` (site/scripts/screenshots.ts) runs it, serves the UI and takes every docs screenshot;
// scripts/docs/demo-scenes.ts sets the states a single screenshot needs (a held stream, a usage limit) and takes them off.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = process.env.RADAR_HOME ? resolve(process.env.RADAR_HOME) : "";
const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
if (!ROOT) throw new Error("set RADAR_HOME to an empty scratch directory (never your own Radar home)");
if (real(ROOT) === real(join(homedir(), ".radar")) || real(ROOT).startsWith(`${real(join(homedir(), ".radar"))}/`))
  throw new Error("refusing to fill ~/.radar: point RADAR_HOME at a scratch directory");
if (existsSync(join(ROOT, "radar.db"))) throw new Error(`${ROOT} already has a Radar database: use an empty directory`);
if (existsSync(ROOT) && readdirSync(ROOT).length) throw new Error(`${ROOT} isn't empty`);

// Like the tests: no keychain, no Time Machine exclusions, no GPU probe, and git that ignores the person's config.
Object.assign(process.env, {
  RADAR_VAULT: "file",
  RADAR_NO_TMUTIL: "1",
  RADAR_NO_GPU_PROBE: "1",
  GIT_AUTHOR_NAME: "Alex Rivera",
  GIT_AUTHOR_EMAIL: "alex@example.com",
  GIT_COMMITTER_NAME: "Alex Rivera",
  GIT_COMMITTER_EMAIL: "alex@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
});

const { answerAsk, escalateAsk } = await import("../../src/inbox/asks.ts");
const { recordLive } = await import("../../src/usage/live-context.ts");
const { driveTick } = await import("../../src/tasks/drive.ts");
const { appendOutput, deliver, tell } = await import("../../src/conductor/tell.ts");
const { askFromWorker, recordExit } = await import("../../src/conductor/worker.ts");
const { finish } = await import("../../src/tasks/finish.ts");
// The modules first, as Radar loads them: their tables are created with the database.
await import("../../src/cli/modules.ts");
const { event, openDb } = await import("../../src/data/db.ts");
const { syncPrs } = await import("../../src/prs/prs.ts");
const { recordUsage } = await import("../../src/harness/index.ts");
const { accountOf, parseRoute } = await import("../../src/harness/routes.ts");
const { loadConfig, patchConfig, writeDefaultConfig } = await import("../../src/lib/config.ts");
const { ensureHome, homeAt } = await import("../../src/lib/home.ts");
const { createLogger } = await import("../../src/lib/log.ts");
const { setSecret } = await import("../../src/secrets/vault.ts");
const { serviceById } = await import("../../src/services/index.ts");
const { hold } = await import("../../src/services/outbox.ts");
const services = await import("../../src/data/tables/services.ts");
const { nowMs, setClock } = await import("../../src/lib/time.ts");
const { RADAR_VERSION } = await import("../../src/lib/version.ts");
const { patchMachine } = await import("../../src/machines/machines.ts");
const { recordVitals } = await import("../../src/machines/vitals.ts");
const { addBelief, createNote } = await import("../../src/memory/notes.ts");
const { createRule } = await import("../../src/memory/rules.ts");
const { addMachine, decodeJoin, redeemJoin } = await import("../../src/machines/trust.ts");
const { noteCall } = await import("../../src/policy/stuck.ts");
const { addRepo, lease } = await import("../../src/pool/pool.ts");
const { setAutonomy } = await import("../../src/tasks/autonomy.ts");
const { writeDraft } = await import("../../src/tasks/pr-draft.ts");
const { createStream } = await import("../../src/tasks/streams.ts");
const { chooseRole } = await import("../../src/tasks/stage-roles.ts");
const { setWorkflow } = await import("../../src/workflows/workflows.ts");
const { saveWorkflow } = await import("../../src/flows/store.ts");
const { starter } = await import("../../src/flows/starters.ts");
const { advanceAll, startRun } = await import("../../src/flows/run.ts");
const flowExecs = await import("../../src/flows/data/wf-execs.ts");
const { claim, createTicket, getTicket, heartbeat, relate, setStatus } = await import("../../src/tasks/tickets.ts");
const { createVoice } = await import("../../src/voices/voices.ts");
const { ingest, record } = await import("../../src/ingest/ingest.ts");
const { recordContext, recordLedger, usageTags } = await import("../../src/usage/ledger.ts");
const { fingerprintOf, passNote, roundBrief, setOutcome } = await import("../../src/review/gate.ts");
const findings = await import("../../src/data/tables/findings.ts");
const reviewRuns = await import("../../src/data/tables/review-runs.ts");
const { FakeGitHub, snap } = await import("../../test/fakes.ts");
type Ledger = import("../../src/harness/harness.ts").Ledger;
type PrSnap = import("../../src/forge/forge.ts").PrSnap;
type Vitals = import("../../src/machines/vitals.ts").Vitals;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Math.floor(Date.now() / 1000) * 1000;
const ago = (ms: number) => NOW - ms;
const at = (ms: number) => setClock(ms);
let seed = 0x5eed;
/** mulberry32: the same week every run. */
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (lo: number, hi: number) => lo + (hi - lo) * rnd();
const int = (lo: number, hi: number) => Math.round(between(lo, hi));
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;

at(ago(8 * DAY));
const home = ensureHome(homeAt(ROOT));
writeDefaultConfig(home);
const PERSON = "human:alex";
const LEAD = "agent:lead";
const R = {
  opus: "claude/subscription/opus@high",
  sonnet: "claude/subscription/sonnet@medium",
  codex: "codex/subscription/gpt-6.2-sol@high",
  codexMed: "codex/subscription/gpt-6.2-sol@medium",
  deepseek: "pi/openrouter/deepseek/deepseek-v4-pro",
} as const;
patchConfig(home, {
  maxWorkers: 7,
  timeZone: "Europe/London",
  routes: {
    lead: [R.opus],
    coder: [R.opus, R.codex],
    shepherd: [R.codex, R.opus],
    "pr-reviewer": [R.codex],
    "code-reviewer": [R.codex],
    reviewer: [R.opus],
    researcher: [R.deepseek, R.opus],
    writer: [R.sonnet],
    "*": [R.opus],
  },
  // OpenRouter's catalog is opt-in: the one model the researcher runs on is picked.
  catalog: { models: { "pi/openrouter/deepseek/deepseek-v4-pro": { enabled: true } } },
});
const cfg = loadConfig(home);
const db = openDb(home.db);
// The conductor's log, as the processes write it (Activity shows it): stamped with the demo's clock.
const log = createLogger({ dir: home.logs, proc: "conductor", console: "off" });
const pc = { db, home, log, actor: PERSON, budget: { minFreeGiB: 0, minFreeInodePct: 0, dockerMaxGB: 0 } };
const wc = { db, home, cfg: { ...cfg, budget: pc.budget }, log };
const conductorPc = { ...pc, actor: "conductor" };

// Two small repos of the person's: the shop and its docs, with GitHub remotes (never fetched: fetch is off).
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function makeRepo(name: string, files: Record<string, string>, remote = `https://github.com/acme/${name}.git`): string {
  const dir = join(ROOT, "code", name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "chore: initial import");
  git(dir, "remote", "add", "origin", remote);
  return dir;
}
const shopPath = makeRepo("shop", {
  "README.md": "# shop\n\nThe storefront and checkout.\n",
  "package.json": '{ "name": "shop", "private": true }\n',
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  ".gitignore": "node_modules/\ndist/\n",
  "src/checkout/summary.tsx": "export const Summary = () => null;\n",
  "src/search/index.ts": "export const search = () => [];\n",
});
const docsPath = makeRepo("docs", {
  "README.md": "# docs\n\nThe shop's help centre and API reference.\n",
  "guides/returns.md": "# Returns\n",
  ".gitignore": "node_modules/\n",
});
addRepo(pc, { path: shopPath, pool_size: 5, fetch: false });
addRepo(pc, { path: docsPath, pool_size: 2, fetch: false });
// The infrastructure repo lives on the company's own Forgejo (connected at the end, as `radar forge add` would).
const infraPath = makeRepo(
  "infra",
  { "README.md": "# infra\n\nTerraform and deploy scripts for the shop.\n", "main.tf": "# the shop's servers\n" },
  "https://git.example.com/acme/infra.git",
);
addRepo(pc, { path: infraPath, pool_size: 1, fetch: false });
/** A ticket's branch with a commit on it, as its worker would leave it. */
function commitOn(repoPath: string, branch: string, file: string, msg: string) {
  git(repoPath, "checkout", "-q", "-B", branch, "main");
  mkdirSync(join(repoPath, file, ".."), { recursive: true });
  writeFileSync(join(repoPath, file), `// ${msg}\nexport {};\n`);
  git(repoPath, "add", "-A");
  git(repoPath, "commit", "-qm", msg);
  git(repoPath, "checkout", "-q", "main");
}

// The person, and what Radar knows about them and the project.
createNote(db, PERSON, {
  id: "me",
  kind: "person",
  title: "Alex Rivera",
  body: "Runs acme/shop on their own: the storefront, checkout and search, plus the docs site. Prefers small PRs, one concern each.",
});
createNote(db, LEAD, {
  id: "shop",
  kind: "project",
  title: "acme/shop",
  body: "The storefront: Next.js app, Postgres, Stripe for payments. Checkout v2 ships behind the checkout_v2 flag.",
});
addBelief(db, LEAD, {
  note: "shop",
  claim: "Payment webhooks must stay idempotent: Stripe retries for up to three days.",
  basis: "confirmed",
  evidence: ["url:https://docs.stripe.com/webhooks"],
});
addBelief(db, LEAD, {
  note: "shop",
  claim: "The e2e suite is the slowest check (about 9 minutes); unit tests run in under a minute.",
  basis: "observed",
  evidence: ["note:shop"],
});
createNote(db, LEAD, {
  id: "docs",
  kind: "project",
  title: "acme/docs",
  body: "The help centre and the storefront API reference. Plain Markdown; deploys on every merge to main.",
});
createNote(db, LEAD, {
  id: "sam-ortiz",
  kind: "person",
  title: "Sam Ortiz",
  body: "Reviews most checkout PRs (sam-ortiz on GitHub). Asks for a test with every bug fix, and for empty states to be handled.",
});
createNote(db, LEAD, {
  id: "stripe",
  kind: "system",
  title: "Stripe",
  body: "Payments: cards, Apple Pay and Google Pay. Webhooks arrive at /api/webhooks/stripe; dev and CI use test mode.",
});
createNote(db, LEAD, {
  id: "search-engine",
  kind: "decision",
  title: "Search runs on Meilisearch",
  body: "Chosen over Postgres full-text search: typo tolerance and facets out of the box, p95 under 50 ms on 40k products. Revisit past 500k products.",
  links: ["note:shop"],
});
addBelief(db, LEAD, {
  note: "stripe",
  claim: "Apple Pay needs the domain verification file served from /.well-known on every storefront domain.",
  basis: "confirmed",
  evidence: ["url:https://docs.stripe.com/apple-pay"],
});
createRule(db, PERSON, {
  statement: "Never log full card numbers or payment tokens, even in tests.",
  domain: "code",
  scope: "repo:shop",
  strength: "must",
  kind: "ruling",
  status: "accepted",
  source: "explicit_ruling",
});
createRule(db, PERSON, {
  statement: "One concern per PR: split refactors from behaviour changes.",
  domain: "code",
  scope: "global",
  strength: "prefer",
  kind: "preference",
  status: "accepted",
  source: "explicit_ruling",
});
createRule(db, PERSON, {
  statement: "Use the money helpers in src/lib/money.ts for any arithmetic on prices; never floats.",
  domain: "code",
  scope: "repo:shop",
  strength: "must",
  kind: "ruling",
  status: "accepted",
  source: "explicit_ruling",
});

at(ago(7 * DAY - 2 * HOUR));
const epicCheckout = createTicket(db, PERSON, { title: "Checkout v2", type: "epic", status: "backlog", repo: "shop" });
const epicSearch = createTicket(db, PERSON, { title: "Search revamp", type: "epic", status: "backlog", repo: "shop" });
createStream(db, PERSON, cfg.maxWorkers, "checkout", {
  title: "Checkout v2",
  match: { epics: [epicCheckout.id] },
  reserve: 2,
  checkouts: { shop: 2 },
  goal: "A one-page checkout with saved cards and Apple Pay, behind the checkout_v2 flag",
  milestone: "Beta for 10% of sessions",
  done_when: "the flag is at 100% with no rise in failed payments",
});
createStream(db, PERSON, cfg.maxWorkers, "search", {
  title: "Search revamp",
  match: { epics: [epicSearch.id] },
  reserve: 1,
  checkouts: { shop: 1 },
  goal: "Typo-tolerant product search with facets, under 150 ms at p95",
  milestone: "Facets live on the catalogue pages",
});
// Checkout's PR rounds: a failing lint check goes to the coder (the fix is mechanical), anything else to the shepherd.
setWorkflow(
  db,
  home,
  LEAD,
  "checkout",
  {
    title: "Checkout v2",
    about: "Lint failures on checkout PRs are mechanical: the coder fixes them without a shepherd's full pass.",
    streams: ["checkout"],
    stages: { "pr-round": [{ role: "coder", when: { checks: "^lint" } }, { role: "shepherd" }] },
  },
  "most checkout PR rounds were lint fixes, and the shepherd spent a full pass on each",
);

const join_ = addMachine({ db, home, cfg }, PERSON, "mac-mini");
redeemJoin(db, decodeJoin(join_.code).s);
patchMachine(db, PERSON, "mac-mini", { max_workers: 3, labels: ["docker"], notes: "The mini in the office: always on." });
patchMachine(db, PERSON, "local", { max_workers: 4 });
/** What the mini's poll says (src/node/hub.ts writes the same columns as it arrives). */
function minePoll(t: number) {
  db.prepare("UPDATE machines SET last_seen = ?, version = ?, refused = NULL WHERE name = 'mac-mini'").run(t, RADAR_VERSION);
  const offers = {
    harnesses: ["claude", "codex", "pi"],
    connections: {
      "claude/subscription": { ready: true, why: null, custom: false },
      "codex/subscription": { ready: true, why: null, custom: false },
      "pi/openrouter": { ready: true, why: null, custom: false },
    },
  };
  db.prepare("UPDATE machines SET offers = ?, cpus = 12, ram_gb = 32, host = 'mac-mini.local' WHERE name = 'mac-mini'").run(
    JSON.stringify(offers),
  );
}

const SECTIONS = (role: string) => [
  { name: "soul", tokens: int(900, 1100) },
  { name: "role", tokens: role === "coder" ? int(2600, 3200) : int(1500, 2400) },
  { name: "rules", tokens: int(500, 900), items: int(3, 7) },
  { name: "memory", tokens: int(600, 2400) },
  { name: "ticket", tokens: int(400, 1800) },
];
const MODEL_ID: Record<string, string> = {
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  "gpt-6.2-sol": "gpt-6.2-sol",
  "deepseek/deepseek-v4-pro": "deepseek/deepseek-v4-pro",
};
const TOOLS_BY_ROLE: Record<string, [string, string | null, number][]> = {
  coder: [
    ["Read", null, 5],
    ["Bash", "pnpm", 6],
    ["Edit", null, 5],
    ["Grep", null, 3],
    ["Bash", "git", 3],
    ["Bash", "rg", 2],
    ["Write", null, 1],
    ["Bash", "node", 1],
    ["Glob", null, 1],
  ],
  shepherd: [
    ["Bash", "gh", 3],
    ["Bash", "pnpm", 4],
    ["Read", null, 4],
    ["Edit", null, 3],
    ["Bash", "git", 4],
    ["Grep", null, 1],
  ],
  researcher: [
    ["WebSearch", null, 4],
    ["WebFetch", null, 4],
    ["Read", null, 4],
    ["Grep", null, 3],
    ["Bash", "rg", 2],
    ["Write", null, 1],
  ],
  writer: [
    ["Read", null, 6],
    ["Edit", null, 5],
    ["Grep", null, 2],
    ["Bash", "pnpm", 1],
    ["Write", null, 2],
  ],
  reviewer: [
    ["Read", null, 7],
    ["Grep", null, 4],
    ["Bash", "git", 3],
    ["Bash", "pnpm", 2],
  ],
  "pr-reviewer": [
    ["Read", null, 7],
    ["Bash", "gh", 3],
    ["Bash", "git", 3],
    ["Grep", null, 3],
    ["Bash", "pnpm", 2],
  ],
  "code-reviewer": [
    ["Read", null, 6],
    ["Bash", "git", 4],
    ["Grep", null, 3],
  ],
  lead: [
    ["Bash", "radar", 9],
    ["Read", null, 2],
    ["Grep", null, 1],
  ],
};
const weighted = (xs: [string, string | null, number][]) => {
  const total = xs.reduce((a, x) => a + x[2], 0);
  let r = rnd() * total;
  for (const x of xs) if ((r -= x[2]) <= 0) return x;
  return xs[0] as [string, string | null, number];
};
let sessions = 0;
/** A run's requests and tool calls, as the harness's transcript would fold them: its window growing from what Radar
 *  compiled, one or two tool calls a request, a compaction when it gets big. */
function ledgerOf(start: number, ms: number, route: string, role: string, o: { ctx0?: number; ctx1?: number } = {}): Ledger {
  const model = MODEL_ID[parseRoute(route).model ?? ""] ?? parseRoute(route).model ?? null;
  const n = Math.max(4, Math.round(ms / between(22_000, 40_000)));
  const ctx0 = o.ctx0 ?? int(14_000, 26_000);
  const ctx1 = o.ctx1 ?? int(60_000, 170_000);
  const requests: Ledger["requests"] = [];
  const tools: Ledger["tools"] = [];
  let prev = 0;
  const skillful = role === "coder" || role === "writer" ? rnd() < 0.5 : false;
  const skill = role === "writer" ? "docs-style" : pick(["frontend-testing", "stripe-payments", "nextjs-routing"]);
  for (let i = 0; i < n; i++) {
    const t = start + 15_000 + Math.round((i / n) * (ms - 30_000));
    let c = Math.round(ctx0 + (ctx1 - ctx0) * (i / Math.max(1, n - 1)) * between(0.92, 1.05));
    const compacted = prev > 150_000 && rnd() < 0.08;
    if (compacted) c = int(30_000, 45_000);
    const input = int(4, 60);
    const fresh = i === 0 || compacted ? c - input : Math.max(200, c - prev);
    const rms = int(2_500, 21_000);
    const nt = rnd() < 0.85 ? 1 : rnd() < 0.5 ? 2 : 0;
    // What the window held, as the transcript fold estimates it (characters / 4): the harness's prompt and tool
    // schemas, Radar's context, then the conversation (src/usage/categories.ts scales it to the window).
    const convo = Math.max(0, c - 16_000);
    const est = {
      system: int(8_500, 9_500),
      schemas: int(6_500, 7_500),
      injected: int(1_500, 4_000),
      skills: skillful ? int(1_200, 2_400) : 0,
      user: int(800, 2_500),
      tools: Math.round(convo * 0.62),
      reasoning: Math.round(convo * 0.13),
      answers: Math.round(convo * 0.25),
    };
    const output = int(120, 2_400);
    const reasoning = Math.round(output * between(0.2, 0.5));
    requests.push({
      seq: i + 1,
      parentTool: null,
      at: t,
      ms: rms,
      ttftMs: int(700, 2_600),
      model,
      input,
      cacheWrite: fresh,
      cacheRead: Math.max(0, c - input - fresh),
      output,
      tools: nt,
      compacted,
      est,
      gen: {
        reasoning,
        reasoningExact: false,
        answers: Math.round((output - reasoning) * 0.4),
        calls: Math.round((output - reasoning) * 0.6),
      },
    });
    for (let k = 0; k < nt; k++) {
      const [tool, program] = weighted(TOOLS_BY_ROLE[role] ?? TOOLS_BY_ROLE.coder!);
      const slow =
        program === "pnpm"
          ? int(4_000, 95_000)
          : program === "gh"
            ? int(1_500, 6_000)
            : tool.startsWith("Web")
              ? int(1_500, 9_000)
              : int(40, 1_500);
      const loads = skillful && tool === "Read" && i < 4 && rnd() < 0.5;
      tools.push({
        requestSeq: i + 1,
        parentTool: null,
        tool,
        program,
        at: t + rms + k * 200,
        ms: slow,
        ok: program === "pnpm" ? rnd() > 0.18 : rnd() > 0.03,
        argTokens: int(20, 400),
        resultTokens: tool === "Read" ? int(400, 6_000) : int(50, 2_500),
        skill: loads ? skill : null,
      });
    }
    prev = c;
  }
  return { session: `demo-${++sessions}`, requests, tools };
}

/** Per million tokens: input, cache read, cache write, output (what each harness reports a run cost). */
const PRICE: Record<string, [number, number, number, number]> = {
  opus: [5, 0.5, 6.25, 25],
  sonnet: [3, 0.3, 3.75, 15],
  "gpt-6.2-sol": [1.25, 0.125, 1.25, 10],
  "deepseek/deepseek-v4-pro": [0.5, 0.05, 0.5, 1.5],
};
/** The run's row in `usage` (holds and caps read it, and Insights' cost), as the harness reports it at the end. */
function usageOf(l: Ledger, route: string, role: string, ticket: string | null, ms: number) {
  const r = parseRoute(route);
  const sum = (k: "input" | "cacheRead" | "cacheWrite" | "output") => l.requests.reduce((a, x) => a + x[k], 0);
  const u = { input: sum("input"), cacheRead: sum("cacheRead"), cacheWrite: sum("cacheWrite"), output: sum("output") };
  const p = PRICE[r.model ?? ""] ?? [1, 0.1, 1, 4];
  const costUsd = Math.round(((u.input * p[0] + u.cacheRead * p[1] + u.cacheWrite * p[2] + u.output * p[3]) / 1e6) * 100) / 100;
  const last = l.requests.at(-1);
  recordUsage(
    db,
    r.harness,
    role,
    ticket,
    { usage: { ...u, costUsd }, model: last?.model ?? null, ms, session: l.session },
    last ? last.input + last.cacheRead + last.cacheWrite : 0,
    r,
    r.effort,
  );
}

type RunOpts = {
  start: number;
  minutes: number;
  route: string;
  machine?: string;
  /** Where the run ends: handed back for review, done, a failed attempt, or still running (no end). */
  end: "review" | "done" | "fail" | "running" | "asked";
  handoff?: string;
  error?: string;
  /** The review gate on the hand-back: off, passed (the default), passed with an advisory finding, or blocked by one. */
  gate?: boolean | { advisory: Flaw } | { blocked: Flaw };
  lease?: boolean;
  beforeHandback?: () => void;
};
/** A review finding, as the gate's reviewers write one. */
type Flaw = { file: string; line: number; kind: string; severity: string; summary: string; scenario: string; reason: string };
/** The two configurations the gate reviews with (reviewTwice). */
const GATE_REVIEWERS = ["codex/subscription/gpt-6.2-sol@medium", "claude/subscription/opus@high"];
const headOf = () => Array.from({ length: 40 }, () => "0123456789abcdef"[Math.floor(rnd() * 16)]).join("");
/** What the gate records for one review (src/review/gate.ts, record): its run, its findings, its event. */
function gateRecord(
  id: string,
  head: string,
  status: "pass" | "blocked",
  flaws: { flaw: Flaw; blocking: boolean }[],
  round: number | null,
) {
  reviewRuns.insert(db, {
    ticket: id,
    head,
    status,
    blocking: flaws.filter((f) => f.blocking).length,
    advisory: flaws.filter((f) => !f.blocking).length,
    at: nowMs(),
    note: null,
  });
  const found = flaws.map(({ flaw, blocking }) => {
    const f = {
      id: `f-${headOf().slice(0, 6)}`,
      source: GATE_REVIEWERS[0] as string,
      verdict: blocking ? "confirmed" : "plausible",
      blocking,
      fingerprint: fingerprintOf(flaw),
      failure_scenario: flaw.scenario,
      ...flaw,
    };
    findings.insert(db, {
      id: f.id,
      ticket: id,
      head,
      source: f.source,
      path: f.file,
      line: f.line,
      kind: f.kind,
      severity: f.severity,
      summary: f.summary,
      scenario: f.scenario,
      verdict: f.verdict,
      reason: f.reason,
      blocking: blocking ? 1 : 0,
      fingerprint: f.fingerprint,
      round,
      created_at: nowMs(),
      class: null,
    });
    return f;
  });
  event(db, "radar", "gate", id, {
    status,
    head,
    blocking: found.filter((f) => f.blocking).length,
    advisory: found.filter((f) => !f.blocking).length,
    reviewers: GATE_REVIEWERS,
  });
  return found;
}
/** One run of a ticket the way the conductor starts it and the worker ends it: the claim, its workers row (the
 *  conductor's insert, src/conductor/conductor.ts), its starting context, its ledger and exit, the hand-back. */
function runTicket(id: string, o: RunOpts): number {
  at(o.start);
  const { epoch, ticket } = claim(db, "conductor", id, `worker-${id}`, cfg.leaseMs);
  const machine = o.machine ?? "local";
  let cwd = machine === "local" ? home.context : `${machine}:`;
  if (o.lease && ticket.repo && machine === "local") {
    const groups = ticket.repo === "shop" ? (ticket.id === runningCheckoutId ? ["checkout", null] : [null]) : [null];
    cwd = lease(conductorPc, id, { deps: false, groups }).path;
  }
  const route = parseRoute(o.route);
  const chosen = chooseRole({ db, home: null }, { ticket });
  db.prepare(
    "INSERT INTO workers (ticket, epoch, tab_id, pane_id, cwd, started_at, route, account, machine, role, stage, workflow) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    id,
    epoch,
    machine === "local" ? `tab-${id}` : null,
    machine === "local" ? `pane-${id}` : null,
    cwd,
    o.start,
    o.route,
    accountOf(route),
    machine,
    chosen.role,
    chosen.stage,
    chosen.workflow,
  );
  db.prepare("UPDATE tickets SET last_machine = ? WHERE id = ?").run(machine, id);
  const role = chosen.role;
  const tags = usageTags(db, id, epoch);
  recordContext(db, id, epoch, SECTIONS(role), tags, o.start + 1500);
  if (o.end === "running") return epoch;
  const ms = o.minutes * MIN;
  const l = ledgerOf(o.start, ms, o.route, role);
  recordLedger(db, id, epoch, l, tags);
  const endAt = o.start + ms;
  at(endAt - 20_000);
  usageOf(l, o.route, role, id, ms);
  if (o.end === "asked") return epoch;
  const actor = `agent:worker-${id}`;
  o.beforeHandback?.();
  if (o.end === "fail") {
    recordExit(wc, id, { code: 1, ms, usd: 0, why: "", account: accountOf(route), route: o.route });
    at(endAt);
    finish(wc, actor, id, epoch, "todo", { error: o.error ?? "tests failed" });
    closeTab(id, epoch);
    return epoch;
  }
  event(db, actor, "handback_pending", id, { epoch, handoff: o.handoff ?? "Done." });
  recordExit(wc, id, { code: 0, ms, usd: 0, why: "", account: accountOf(route), route: o.route });
  if (o.gate !== false && ticket.repo) {
    // The review gate's reviewer, on the branch it handed back.
    const gt = usageTags(db, id, epoch, { role: "code-reviewer", route: R.codexMed });
    const gl = ledgerOf(endAt - 5 * MIN, 4 * MIN, R.codexMed, "code-reviewer", { ctx0: 30_000, ctx1: 70_000 });
    recordLedger(db, id, epoch, gl, gt);
    at(endAt - 5_000);
    usageOf(gl, R.codexMed, "code-reviewer", id, 4 * MIN);
    const head = headOf();
    if (typeof o.gate === "object" && "blocked" in o.gate) {
      const found = gateRecord(id, head, "blocked", [{ flaw: o.gate.blocked, blocking: true }], 1);
      const r = { status: "blocked", head, round: 1, blocking: found, advisory: [], reviewers: GATE_REVIEWERS } as const;
      at(endAt);
      finish(wc, actor, id, epoch, "todo", { handoff: [o.handoff ?? "Done.", roundBrief(r as never, id)].join("\n\n"), handedBack: true });
      closeTab(id, epoch);
      return epoch;
    }
    const advisory = typeof o.gate === "object" && "advisory" in o.gate ? [{ flaw: o.gate.advisory, blocking: false }] : [];
    const found = gateRecord(id, head, "pass", advisory, null);
    const r = { status: "pass", head, blocking: [], advisory: found, reviewers: GATE_REVIEWERS } as const;
    at(endAt);
    finish(wc, actor, id, epoch, o.end === "done" ? "done" : "review", { handoff: `${o.handoff ?? "Done."}\n\n${passNote(r as never)}` });
    closeTab(id, epoch);
    return epoch;
  }
  at(endAt);
  finish(wc, actor, id, epoch, o.end === "done" ? "done" : "review", { handoff: o.handoff ?? "Done." });
  closeTab(id, epoch);
  return epoch;
}
/** The conductor's sweep closing an ended run's tab after its grace (src/conductor/conductor.ts). */
const closeTab = (id: string, epoch: number) =>
  db.prepare("UPDATE workers SET tab_closed = 1 WHERE ticket = ? AND epoch = ?").run(id, epoch);
/** Radar's own conversation with the person: a session's requests (folded from its transcript), tagged as the lead. */
function leadSession(start: number, minutes: number) {
  const tags = usageTags(db, null, null, { role: "lead", route: R.opus });
  const sess = `demo-lead-${start}`;
  recordContext(
    db,
    null,
    null,
    [
      { name: "soul", tokens: 1_000 },
      { name: "role", tokens: 5_200 },
      { name: "situation", tokens: int(2_000, 6_000) },
      { name: "rules", tokens: 800, items: 5 },
    ],
    tags,
    start,
    sess,
  );
  const l = { ...ledgerOf(start, minutes * MIN, R.opus, "lead", { ctx0: 30_000, ctx1: int(90_000, 240_000) }), session: sess };
  recordLedger(db, null, null, l, tags);
  // What `radar lead` records as it starts (src/lead/sessions.ts): the ledger covers Radar's sessions from the first.
  db.prepare("INSERT INTO job_runs (job, at, status, note) VALUES ('lead-session', ?, 'ok', ?)").run(
    start,
    JSON.stringify({ id: sess, resumed: false, harness: "claude", route: R.opus }),
  );
  at(start + minutes * MIN);
  usageOf(l, R.opus, "lead", null, minutes * MIN);
}

// The week behind.
const gh = new FakeGitHub();
const prc = {
  db,
  home,
  cfg: { ...cfg, prShepherd: "on" as const, prReviews: "draft" as const },
  log,
  gh,
  slugOf: (r: { name: string }) => `acme/${r.name}`,
};
const pr = (n: number, repo: string, branch: string, title: string, o: Partial<PrSnap> = {}): PrSnap => {
  const p = snap(n, {
    owner: "acme",
    name: repo,
    url: `https://github.com/acme/${repo}/pull/${n}`,
    title,
    headRef: branch,
    headSha: `${n}a${int(100000, 999999)}f`,
    ...o,
  });
  gh.set(p);
  return p;
};
const sync = (t: number) => {
  at(t);
  syncPrs(prc);
};
const done = (id: string, t: number) => {
  at(t);
  setStatus(db, PERSON, id, "done");
};
let runningCheckoutId = "";

type Past = {
  title: string;
  stream?: "checkout" | "search";
  repo?: string;
  role?: string;
  route: string;
  day: number;
  hour: number;
  minutes: number;
  by?: string;
  pr?: number;
  machine?: string;
  /** Its first hand-back is blocked in review by this finding; a second run fixes it and passes with an advisory one. */
  rounds?: { blocked: Flaw; fix: string; advisory: Flaw };
  /** Titles of earlier tickets it builds on (each blocks it). */
  after?: string[];
};
// Done this week: the work that's behind the person, spread over the days and the two machines.
const past: Past[] = [
  { title: "Extract cart totals into a pure pricing module", stream: "checkout", route: R.opus, day: 6, hour: 10, minutes: 34, pr: 118 },
  {
    title: "Store saved payment methods per customer (Stripe customer + payment method ids)",
    stream: "checkout",
    route: R.opus,
    day: 6,
    hour: 14,
    minutes: 52,
    pr: 121,
  },
  {
    title: "Research: Postgres full-text search vs Meilisearch for 40k products",
    stream: "search",
    role: "researcher",
    route: R.deepseek,
    day: 6,
    hour: 11,
    minutes: 26,
  },
  {
    title: "Fix flaky test: order confirmation email snapshot",
    route: R.codex,
    day: 6,
    hour: 16,
    minutes: 14,
    pr: 119,
    machine: "mac-mini",
  },
  {
    title: "Review: saved-card storage against PCI DSS guidance",
    stream: "checkout",
    after: ["Store saved payment methods per customer (Stripe customer + payment method ids)"],
    role: "reviewer",
    route: R.opus,
    day: 5,
    hour: 9,
    minutes: 21,
  },
  {
    title: "Address form with inline validation and postcode lookup",
    stream: "checkout",
    route: R.opus,
    day: 5,
    hour: 11,
    minutes: 47,
    pr: 124,
  },
  {
    title: "Index products and variants into Meilisearch on publish",
    stream: "search",
    route: R.codex,
    day: 5,
    hour: 13,
    minutes: 41,
    pr: 125,
    machine: "mac-mini",
  },
  { title: "Upgrade to Node 26 and drop the fetch polyfill", route: R.codex, day: 5, hour: 15, minutes: 29, pr: 126, machine: "mac-mini" },
  { title: "Audit: which pages ship more than 200 KB of JavaScript", role: "researcher", route: R.deepseek, day: 5, hour: 20, minutes: 18 },
  {
    title: "Search API: /api/search with pagination and a 150 ms budget",
    stream: "search",
    route: R.opus,
    day: 4,
    hour: 10,
    minutes: 58,
    pr: 127,
  },
  {
    title: "Docs: getting started with the storefront API",
    repo: "docs",
    role: "writer",
    route: R.sonnet,
    day: 4,
    hour: 12,
    minutes: 24,
    pr: 41,
  },
  {
    title: "Saved cards UI: pick, add and remove a card at checkout",
    stream: "checkout",
    after: ["Review: saved-card storage against PCI DSS guidance"],
    route: R.opus,
    day: 4,
    hour: 14,
    minutes: 63,
    pr: 129,
  },
  { title: "Lazy-load product images below the fold", route: R.codex, day: 4, hour: 17, minutes: 22, pr: 130, machine: "mac-mini" },
  {
    title: "Payment webhook: make order creation idempotent on event id",
    stream: "checkout",
    route: R.opus,
    day: 3,
    hour: 9,
    minutes: 44,
    pr: 131,
  },
  {
    title: "Search: ranking by popularity and stock",
    stream: "search",
    route: R.codex,
    day: 3,
    hour: 11,
    minutes: 37,
    pr: 132,
    machine: "mac-mini",
  },
  {
    title: "Docs: document the webhook retry behaviour",
    repo: "docs",
    role: "writer",
    route: R.sonnet,
    day: 3,
    hour: 15,
    minutes: 16,
    pr: 42,
  },
  { title: "Rate-limit the login endpoint per IP and per account", route: R.opus, day: 3, hour: 22, minutes: 31, pr: 133 },
  {
    title: "Research: how competitors show delivery estimates at checkout",
    stream: "checkout",
    role: "researcher",
    route: R.deepseek,
    day: 2,
    hour: 10,
    minutes: 19,
  },
  {
    title: "Checkout v2: shipping method step with live rates",
    stream: "checkout",
    route: R.opus,
    day: 2,
    hour: 13,
    minutes: 71,
    pr: 134,
    after: ["Extract cart totals into a pure pricing module", "Address form with inline validation and postcode lookup"],
  },
  { title: "Search results page: grid, list and sort controls", stream: "search", route: R.opus, day: 2, hour: 15, minutes: 49, pr: 135 },
  {
    title: "Fix: currency rounding in the order summary for JPY",
    route: R.codex,
    day: 2,
    hour: 19,
    minutes: 12,
    pr: 136,
    machine: "mac-mini",
  },
  { title: "Remove the deprecated v1 cart endpoints", route: R.codex, day: 1, hour: 9, minutes: 27, pr: 138, machine: "mac-mini" },
  {
    title: "Docs: refresh the checkout screenshots and copy",
    repo: "docs",
    role: "writer",
    route: R.sonnet,
    day: 1,
    hour: 11,
    minutes: 21,
    pr: 43,
  },
  {
    title: "Analytics: send checkout step events server-side",
    stream: "checkout",
    route: R.opus,
    day: 1,
    hour: 14,
    minutes: 38,
    pr: 140,
    rounds: {
      blocked: {
        file: "src/analytics/events.ts",
        line: 42,
        kind: "privacy",
        severity: "high",
        summary: "The checkout_step event sends the customer's email in its properties",
        scenario:
          "Every step of every checkout puts an email address into the analytics provider, which the privacy policy says it never receives.",
        reason: "events.ts:42 spreads the whole session.customer into properties; customer.email is in it.",
      },
      fix: "Round 2: the event now sends only the customer id and the step; a test checks no property looks like an email.",
      advisory: {
        file: "src/analytics/events.ts",
        line: 61,
        kind: "robustness",
        severity: "low",
        summary: "A failed send is dropped silently; a counter would show how many are lost",
        scenario: "If the provider is down for an hour, the funnel shows a dip that isn't real and nothing says why.",
        reason: "send() catches and ignores every error.",
      },
    },
  },
];
const dayAt = (day: number, hour: number, min = 0) => {
  const d = new Date(NOW - day * DAY);
  d.setHours(hour, min, 0, 0);
  return d.getTime();
};
const created: Record<string, string> = {};
for (const p of past) {
  const start = dayAt(p.day, p.hour, int(0, 40));
  at(start - int(20, 140) * MIN);
  const t = createTicket(db, p.by ?? (rnd() < 0.6 ? LEAD : PERSON), {
    title: p.title,
    repo: p.role === "researcher" || p.role === "reviewer" ? null : (p.repo ?? "shop"),
    role: p.role ?? null,
    parent: p.stream === "checkout" ? epicCheckout.id : p.stream === "search" ? epicSearch.id : null,
    blockedBy: (p.after ?? []).map((x) => created[x] as string),
  });
  created[p.title] = t.id;
  const handoff = "Done: the change is on its branch and the checks pass locally.";
  const round2 = p.rounds ? 14 : 0;
  if (p.rounds) {
    runTicket(t.id, {
      start,
      minutes: p.minutes,
      route: p.route,
      machine: p.machine,
      end: "review",
      handoff,
      gate: { blocked: p.rounds.blocked },
    });
    const fix = p.rounds.fix;
    runTicket(t.id, {
      start: start + (p.minutes + 1) * MIN,
      minutes: round2 - 1,
      route: p.route,
      machine: p.machine,
      end: "review",
      handoff: fix,
      gate: { advisory: p.rounds.advisory },
      // The worker records each finding's outcome before it hands back (hand-back is refused until it has).
      beforeHandback: () => {
        for (const f of findings.list(db, { ticket: t.id })) setOutcome(db, `agent:worker-${t.id}`, f.id, "fixed", fix);
      },
    });
  } else runTicket(t.id, { start, minutes: p.minutes, route: p.route, machine: p.machine, end: "review", handoff });
  if (p.pr) {
    const branch = getTicket(db, t.id)?.branch as string;
    at(start + (p.minutes + round2) * MIN + 3 * MIN);
    event(db, PERSON, "pr_created", t.id, {
      pr: `acme/${p.repo ?? "shop"}#${p.pr}`,
      url: `https://github.com/acme/${p.repo ?? "shop"}/pull/${p.pr}`,
      branch,
      base: "main",
      draft: false,
    });
    pr(p.pr, p.repo ?? "shop", branch, p.title, { reviewDecision: "APPROVED" });
    sync(start + (p.minutes + round2) * MIN + 5 * MIN);
    gh.set({ ...(gh.prs.get(`acme/${p.repo ?? "shop"}#${p.pr}`) as PrSnap), state: "MERGED" });
    sync(start + (p.minutes + round2) * MIN + int(40, 180) * MIN);
  }
  done(t.id, start + (p.minutes + round2) * MIN + int(60, 200) * MIN);
}
// Radar's own sessions: a few a day, mornings and evenings.
// Before this week Radar mostly planned with the person (a session or two a working day); this week the workers took off.
for (let d = 55; d >= 7; d--) {
  const wd = new Date(dayAt(d, 12)).getDay();
  if (wd === 0 || (wd === 6 && rnd() < 0.7)) continue;
  for (const h of [9, 14, 19].slice(0, int(1, 3))) leadSession(dayAt(d, h, int(0, 40)), int(15, 50));
}
// All of them end before this morning's conversation starts, which stays Radar's latest session (the Radar panel's).
for (let d = 6; d >= 0; d--)
  for (const h of d === 0 ? [7] : [8, 13, 18]) {
    const start = dayAt(d, h, int(0, 30));
    const minutes = int(18, 55);
    if (start + minutes * MIN < NOW - 75 * MIN) leadSession(start, minutes);
  }

// A load test that failed three times and parked.
at(dayAt(2, 9));
const loadTest = createTicket(db, LEAD, {
  title: "Load-test the payment webhook at 50 requests a second",
  repo: "shop",
  parent: epicCheckout.id,
});
for (const [i, err] of [
  "pnpm test:load exited 1: k6 thresholds failed (p95 812 ms > 500 ms)",
  "pnpm test:load exited 1: k6 thresholds failed (p95 790 ms > 500 ms)",
  "pnpm test:load exited 1: the local Stripe mock ran out of connections",
].entries()) {
  const t0 = dayAt(2, 9) + i * 50 * MIN + 2 * MIN;
  runTicket(loadTest.id, { start: t0, minutes: 18 + i * 4, route: R.opus, end: "fail", error: err });
}
// One the person called off.
at(dayAt(3, 16));
const cancelled = createTicket(db, PERSON, { title: "Migrate analytics to a hosted product-analytics tool", repo: "shop" });
at(dayAt(2, 8, 30));
setStatus(db, PERSON, cancelled.id, "cancelled", { reason: "keeping analytics in-house for now" });

// Today. Checkout: Apple Pay is approved and green (yours to merge); the order summary's PR has a failing check, a round ran
// and another is queued; the flag wiring runs now on this machine, declined payments on the mini; a chain waits.
at(ago(9 * HOUR));
const applePay = createTicket(db, LEAD, {
  title: "Apple Pay and Google Pay buttons on the one-page checkout",
  repo: "shop",
  parent: epicCheckout.id,
  blockedBy: [created["Saved cards UI: pick, add and remove a card at checkout"] as string],
});
const summary = createTicket(db, LEAD, {
  title: "Order summary sidebar with editable quantities",
  repo: "shop",
  parent: epicCheckout.id,
  blockedBy: [created["Checkout v2: shipping method step with live rates"] as string],
});
runTicket(applePay.id, {
  start: ago(8 * HOUR + 40 * MIN),
  minutes: 56,
  route: R.opus,
  end: "review",
  handoff:
    "Apple Pay and Google Pay through Stripe's Payment Request button, shown only where the browser supports it. Domain verification file added under public/.well-known. Tested in Safari and Chrome; e2e covers the fallback.",
});
const applePayBranch = getTicket(db, applePay.id)?.branch as string;
commitOn(shopPath, applePayBranch, "src/checkout/wallets.tsx", "feat(checkout): Apple Pay and Google Pay buttons");
at(ago(7 * HOUR + 35 * MIN));
event(db, PERSON, "pr_created", applePay.id, {
  pr: "acme/shop#141",
  url: "https://github.com/acme/shop/pull/141",
  branch: applePayBranch,
  base: "main",
  draft: false,
});
pr(141, "shop", applePayBranch, "feat(checkout): Apple Pay and Google Pay buttons", {
  checks: [
    { name: "test", state: "pass", url: null },
    { name: "e2e (chromium)", state: "pending", url: null },
    { name: "lint", state: "pass", url: null },
  ],
});
sync(ago(7 * HOUR + 30 * MIN));
pr(141, "shop", applePayBranch, "feat(checkout): Apple Pay and Google Pay buttons", {
  reviewDecision: "APPROVED",
  checks: [
    { name: "test", state: "pass", url: null },
    { name: "e2e (chromium)", state: "pass", url: null },
    { name: "lint", state: "pass", url: null },
  ],
});
sync(ago(3 * HOUR));

runTicket(summary.id, {
  start: ago(7 * HOUR),
  minutes: 48,
  route: R.opus,
  end: "review",
  handoff: "Sidebar with line items, editable quantities (debounced, server-validated) and totals from the pricing module.",
});
const summaryBranch = getTicket(db, summary.id)?.branch as string;
at(ago(6 * HOUR));
event(db, PERSON, "pr_created", summary.id, {
  pr: "acme/shop#142",
  url: "https://github.com/acme/shop/pull/142",
  branch: summaryBranch,
  base: "main",
  draft: false,
});
const failing = (sha: string, threads: PrSnap["threads"] = []) =>
  pr(142, "shop", summaryBranch, "feat(checkout): order summary sidebar with editable quantities", {
    headSha: sha,
    checks: [
      { name: "test", state: "pass", url: null },
      { name: "e2e (chromium)", state: "fail", url: "https://github.com/acme/shop/actions/runs/88412093" },
      { name: "lint", state: "pass", url: null },
    ],
    threads,
  });
failing("142b7c1e0a");
sync(ago(5 * HOUR + 40 * MIN));
// Its first round: the PR's own ticket, queued by the follower, runs and pushes a fix.
const round = db.prepare("SELECT ticket FROM prs WHERE key = 'acme/shop#142'").get() as { ticket: string };
runTicket(round.ticket, {
  start: ago(5 * HOUR + 30 * MIN),
  minutes: 26,
  route: R.codex,
  machine: "mac-mini",
  end: "review",
  gate: false,
  handoff: "Round 1: the quantity stepper's e2e selector changed; updated the test and the aria-label. Pushed.",
});
at(ago(5 * HOUR));
event(db, "radar", "pr_pushed", round.ticket, { pr: "acme/shop#142", from: "142b7c1e0a", to: "142d93f71b" });
failing("142d93f71b", [
  {
    id: "PRRT_kw1",
    path: "src/checkout/summary.tsx",
    line: 88,
    isResolved: false,
    isOutdated: false,
    comments: [
      {
        id: "c1",
        author: "sam-ortiz",
        body: "Quantity 0 should remove the line, not leave an empty row. Can we handle that here?",
        url: "https://github.com/acme/shop/pull/142#discussion_r1",
        at: new Date(ago(2 * HOUR)).toISOString(),
        trusted: true,
      },
    ],
  },
]);
sync(ago(2 * HOUR));

// A reviewer the person works with asked for their review of a PR; Radar's pr-reviewer is drafting it.
at(ago(3 * HOUR));
gh.asked.push(
  snap(143, {
    owner: "acme",
    name: "shop",
    url: "https://github.com/acme/shop/pull/143",
    title: "Add a VAT breakdown to invoice PDFs",
    author: "sam-ortiz",
    headRef: "sam/invoice-vat",
    headSha: "143e0f99aa",
    headOwner: "acme",
    reviewRequested: ["me"],
  }),
);
gh.set(gh.asked[0] as PrSnap);
sync(ago(2 * HOUR + 30 * MIN));
const review = db.prepare("SELECT ticket FROM prs WHERE key = 'acme/shop#143'").get() as { ticket: string };

// Running now.
at(ago(2 * HOUR));
const flag = createTicket(db, LEAD, {
  title: "Wire the checkout_v2 flag into the storefront router",
  repo: "shop",
  parent: epicCheckout.id,
  brief:
    "Route /checkout to the v2 page when the flag is on for the session; keep v1 as the fallback. The flag service is already in src/lib/flags.ts.",
});
runningCheckoutId = flag.id;
const rollout = createTicket(db, LEAD, {
  title: "Roll out to 10% of sessions, with a kill switch",
  repo: "shop",
  parent: epicCheckout.id,
  blockedBy: [flag.id],
});
createTicket(db, LEAD, {
  title: "Checkout funnel dashboard: drop-off by step",
  repo: "shop",
  parent: epicCheckout.id,
  blockedBy: [rollout.id, created["Analytics: send checkout step events server-side"] as string],
});
const declined = createTicket(db, LEAD, {
  title: "Retry declined payments with a clear error state",
  repo: "shop",
  parent: epicCheckout.id,
  blockedBy: [created["Payment webhook: make order creation idempotent on event id"] as string],
});
const long = createTicket(db, PERSON, {
  title:
    "Find out why guest checkout sessions sometimes lose their cart after the payment provider redirects back on Safari with Intelligent Tracking Prevention on",
  role: "researcher",
  brief: "Two support tickets this week; can't reproduce in Chrome.",
});
const returns = createTicket(db, LEAD, { title: "Docs: rewrite the returns and refunds guide", repo: "docs", role: "writer" });
const typo = createTicket(db, LEAD, {
  title: "Search: typo tolerance and synonyms for common product terms",
  repo: "shop",
  parent: epicSearch.id,
});
const facets = createTicket(db, LEAD, { title: "Search: facet counts for size, colour and brand", repo: "shop", parent: epicSearch.id });
const ordersApi = createTicket(db, LEAD, { title: "Docs: API reference for the /orders endpoints", repo: "docs", role: "writer" });
const avif = createTicket(db, PERSON, { title: "Serve product images as AVIF with a WebP fallback", repo: "shop" });

// The /orders reference was handed back an hour ago, with its PR draft: yours to read.
runTicket(ordersApi.id, {
  start: ago(2 * HOUR + 10 * MIN),
  minutes: 31,
  route: R.sonnet,
  end: "review",
  handoff:
    "Wrote the reference from the route handlers and the OpenAPI types; every example was run against the dev server. Two endpoints (bulk cancel, refunds) aren't public yet, so I left them out.",
});
const ordersBranch = getTicket(db, ordersApi.id)?.branch as string;
commitOn(docsPath, ordersBranch, "api/orders.md", "docs(api): reference for the /orders endpoints");
writeDraft(
  home,
  ordersApi.id,
  "# docs(api): reference for the /orders endpoints\n\nAdds the API reference for `GET /orders`, `GET /orders/:id`, `POST /orders` and `POST /orders/:id/cancel`.\n\n- Each endpoint has its parameters, a request and a response, generated from the OpenAPI types\n- Every example was run against the dev server\n- Error codes are listed once, at the top, and linked from each endpoint\n\nBulk cancel and refunds aren't public yet, so they're left out.\n",
);

// Facets: its worker stopped to ask; Radar passed the question on.
const facetsEpoch = runTicket(facets.id, { start: ago(95 * MIN), minutes: 22, route: R.opus, end: "asked" });
at(ago(72 * MIN));
const q = askFromWorker(
  wc,
  `agent:worker-${facets.id}`,
  {
    ticket: facets.id,
    question: "Should out-of-stock variants count toward the facet totals?",
    why: "Counting them makes the numbers match the catalogue; leaving them out matches what a shopper can buy today.",
    options: [
      { choice: "Count only what's in stock", cost: "a stock join on every query", risk: "totals change as stock moves" },
      { choice: "Count everything, and grey out what's out of stock", cost: "none" },
    ],
    recommend: 0,
  },
  { ticket: facets.id, epoch: facetsEpoch },
);
at(ago(65 * MIN));
escalateAsk(db, LEAD, q.id, "It changes what shoppers see on every catalogue page: a product call, not a code one.", { recommend: 0 });
closeTab(facets.id, facetsEpoch);

// The workers running now: this machine has four, the mini two.
const live: { id: string; route: string; machine?: string; ago: number; ctx: number; steps: number; lines: string[]; calls: string[] }[] = [
  {
    id: flag.id,
    route: R.opus,
    ago: 38 * MIN,
    ctx: 142_000,
    steps: 61,
    calls: [
      "Read src/lib/flags.ts",
      "pnpm vitest run src/checkout",
      "Edit src/app/checkout/page.tsx",
      "pnpm vitest run src/checkout/router.test.ts",
    ],
    lines: [
      "Reading src/lib/flags.ts and the middleware that sets the session id",
      "The flag is evaluated per session in middleware; the router can read it from the request headers.",
      "Editing src/app/checkout/page.tsx: render CheckoutV2 when flags.checkout_v2 is on",
      "Running pnpm vitest run src/checkout",
      "  ✓ src/checkout/router.test.ts (6 tests) 412ms",
      "  ✓ src/checkout/v1.test.ts (14 tests) 1.2s",
      "Adding a test for the fallback when the flag service times out",
    ],
  },
  {
    id: declined.id,
    route: R.codex,
    machine: "mac-mini",
    ago: 24 * MIN,
    ctx: 88_000,
    steps: 34,
    calls: ["rg -n 'card_declined' src", "pnpm vitest run src/payments", "Edit src/payments/errors.ts"],
    lines: [
      "rg -n 'card_declined' src",
      "src/payments/stripe.ts:211: if (err.code === 'card_declined') throw new PaymentError(err)",
      "Mapping Stripe decline codes to messages a shopper can act on",
      "Edit src/payments/errors.ts (+48 -6)",
      "pnpm vitest run src/payments",
      "  ✓ 23 passed",
    ],
  },
  {
    id: typo.id,
    route: R.codex,
    machine: "mac-mini",
    ago: 52 * MIN,
    ctx: 117_000,
    steps: 49,
    calls: ["Read src/search/index.ts", "pnpm tsx scripts/search-eval.ts", "Edit src/search/synonyms.ts"],
    lines: [
      "Setting typoTolerance: minWordSizeForTypos { oneTypo: 4, twoTypos: 8 }",
      "Adding synonyms: tee/t-shirt, hoodie/sweatshirt, trainers/sneakers",
      "pnpm tsx scripts/search-eval.ts",
      "  queries: 200  recall@10: 0.91 (was 0.78)  p95: 41 ms",
      "Checking the misspellings from last week's zero-result queries",
    ],
  },
  {
    id: long.id,
    route: R.deepseek,
    ago: 17 * MIN,
    ctx: 64_000,
    steps: 22,
    calls: ["WebSearch Safari ITP cross-site redirect cookies SameSite", "Read src/middleware.ts"],
    lines: [
      "Searching: Safari ITP cookie partitioning after a cross-site redirect",
      "Reading src/middleware.ts: the cart cookie is SameSite=Strict",
      "A Strict cookie isn't sent on the top-level redirect back from the payment page, so the session looks new",
      "Checking whether Lax is enough, and what the payment provider's return URL does",
    ],
  },
  {
    id: returns.id,
    route: R.sonnet,
    ago: 11 * MIN,
    ctx: 41_000,
    steps: 15,
    calls: ["Read guides/returns.md", "Edit guides/returns.md"],
    lines: [
      "Reading guides/returns.md and the returns policy in the shop's settings",
      "Restructuring: eligibility, how to start a return, refunds, exchanges",
      "Edit guides/returns.md (+92 -61)",
    ],
  },
  {
    id: review.ticket,
    route: R.codex,
    ago: 29 * MIN,
    ctx: 73_000,
    steps: 27,
    calls: ["gh pr diff 143", "pnpm vitest run src/invoices", "Read src/invoices/pdf.ts"],
    lines: [
      "gh pr diff 143",
      "Reading src/invoices/pdf.ts and the tax tables",
      "pnpm vitest run src/invoices",
      "  ✓ 9 passed",
      "The VAT total is summed from rounded line amounts: off by a cent on mixed-rate orders",
    ],
  },
];
for (const w of live) {
  const epoch = runTicket(w.id, {
    start: ago(w.ago),
    minutes: 0,
    route: w.route,
    machine: w.machine,
    end: "running",
    lease: w.machine === undefined && Boolean(getTicket(db, w.id)?.repo) && !getTicket(db, w.id)?.base,
  });
  const ws = ago(w.ago);
  w.calls.forEach((what, i) => {
    at(ws + ((i + 1) / (w.calls.length + 1)) * w.ago);
    const [name, ...rest] = what.split(" ");
    const tool = ["Read", "Edit", "WebSearch"].includes(name as string)
      ? name === "Edit"
        ? "edit"
        : name === "Read"
          ? "read"
          : "other"
      : "bash";
    noteCall(
      db,
      w.id,
      epoch,
      tool === "bash"
        ? { tool: "bash", name: "Bash", input: { command: what }, cwd: "/" }
        : { tool: tool as "read", name: name as string, input: { file_path: rest.join(" "), query: rest.join(" ") }, cwd: "/" },
      false,
    );
  });
  for (const l of w.lines) appendOutput(home, w.id, epoch, l);
  at(ago(int(10, 40) * 1000));
  recordLive(db, w.id, epoch, {
    context: w.ctx,
    requests: w.steps,
    tokens: w.steps * Math.round(w.ctx * 0.62),
    model: MODEL_ID[parseRoute(w.route).model ?? ""] ?? null,
  });
}
at(ago(20 * MIN));
tell(db, LEAD, flag.id, "The flag service caches for 60 s per session: no need to memoise it again in the router.");
at(ago(19 * MIN));
deliver(db, flag.id, getTicket(db, flag.id)?.claim_epoch ?? null, "mid-run");
at(ago(9 * MIN));
tell(db, LEAD, long.id, "Support says both reports were on iOS 19, after paying with a card that asked for 3-D Secure.");

// Search runs at autonomy 1: what Radar queues there waits for the person's yes. It's set after the running workers'
// claims in the event log, as it was set after they started: the autonomy-respected invariant reads the log's order.
at(ago(50 * MIN));
setAutonomy({ db, home, cfg }, PERSON, "search", { level: 1, why: "new stream: I want to see each batch first" });
const hl = createTicket(db, LEAD, { title: "Search: highlight the matched terms in results", repo: "shop", parent: epicSearch.id });
createTicket(db, LEAD, {
  title: "Search: keyboard navigation in the results dropdown",
  repo: "shop",
  parent: epicSearch.id,
  blockedBy: [hl.id],
});

// Proposals from workers: in the backlog, for Radar to weigh.
at(ago(4 * HOUR));
createTicket(db, `agent:worker-${created["Search: ranking by popularity and stock"]}`, {
  title: "Cache the 500 most popular queries at the edge for 60 s",
  repo: "shop",
  discoveredFrom: created["Search: ranking by popularity and stock"] ?? null,
  brief: "Half of search traffic is 500 queries; the engine answers them in ~40 ms but the edge could in ~5.",
});
at(ago(3 * HOUR + 10 * MIN));
createTicket(db, `agent:worker-${created["Remove the deprecated v1 cart endpoints"]}`, {
  title: "Drop the unused legacy coupon tables",
  repo: "shop",
  discoveredFrom: created["Remove the deprecated v1 cart endpoints"] ?? null,
});
// A rule Radar learned from the person's edits, waiting for their yes.
at(ago(5 * HOUR));
createRule(db, LEAD, {
  statement: "Name React components' test files after the component (Summary.test.tsx), next to it, not in __tests__.",
  domain: "code",
  scope: "repo:shop",
  strength: "prefer",
  kind: "habit",
  status: "proposed",
  source: "repeated_edit",
  evidence: [
    `ticket:${created["Saved cards UI: pick, add and remove a card at checkout"]}`,
    `ticket:${created["Address form with inline validation and postcode lookup"]}`,
    `ticket:${summary.id}`,
  ],
});
// A worker's question Radar answered itself.
at(ago(6 * HOUR + 20 * MIN));
const q2 = askFromWorker(
  wc,
  `agent:worker-${avif.id}`,
  { ticket: null, question: "Is sharp already a dependency, or should the image route use the platform's optimiser?" },
  {},
);
at(ago(6 * HOUR + 15 * MIN));
answerAsk(db, LEAD, q2.id, { text: "sharp is already in package.json (used by the OG image route): use it." });

// How the person writes, and how the company does: the voices Radar drafts in.
at(ago(12 * DAY));
createVoice(db, PERSON, {
  name: "me",
  description: "Alex, in Slack, PR comments and replies to customers",
  card: {
    traits: ["direct", "warm but brief", "plain words"],
    do: ["lead with the answer", "say what happens next and when", "use the customer's name once"],
    dont: ["apologise more than once", "promise dates I haven't given", "exclamation marks"],
    lexicon: ["checkout v2", "the shop", "ship"],
    notes: "Signs off with just the name. Short paragraphs; no bullet lists in replies to customers.",
  },
  examples: [
    "Thanks, Jordan. We found it: Safari dropped the cart after the card check. The fix goes out tomorrow, and your order went through once.",
    "Merging Apple Pay now. Profile the webhook first, then retry the load test.",
  ],
});
createVoice(db, PERSON, {
  name: "acme",
  description: "Acme's help centre, release notes and emails to customers",
  card: {
    traits: ["friendly", "precise", "calm"],
    do: ["second person", "one idea per sentence", "link to the help article"],
    dont: ["jargon", "blame the customer", "marketing superlatives"],
    lexicon: ["order", "basket", "help centre"],
    notes: "British spelling. Headings in sentence case.",
  },
  examples: [
    "You can now save a card at checkout. Next time, pick it and pay in one tap. To remove it, open Account, then Payment methods.",
  ],
});

// Two meetings Radar read, and what came out of them: commitments (with the line each quotes), decisions, beliefs.
const ic = { db, home, cfg, log, actor: PERSON };
function meeting(daysAgo: number, title: string, text: string, x: Parameters<typeof record>[3]) {
  at(ago(daysAgo * DAY));
  const date = new Date(ago(daysAgo * DAY)).toISOString().slice(0, 10);
  const { source } = ingest(ic, { text, name: `${title}.txt`, title, date });
  record(ic, source, text.split("\n"), { ...x, title, date });
}
const isoIn = (days: number) => new Date(NOW + days * DAY).toISOString().slice(0, 10);
meeting(
  3,
  "Checkout v2 weekly",
  [
    "Alex: Apple Pay is in review. Where are we on saved cards?",
    "Sam: Saved cards shipped behind the flag. I'll review the order summary PR by Friday.",
    "Priya: Support sees a cart emptying on Safari after 3-D Secure. I'll send two customer reports to Radar today.",
    "Alex: I'll decide on the 10% rollout date once the flag wiring lands.",
    "Sam: We agreed the funnel dashboard waits for the server-side events.",
    "Alex: I'll write the release note for saved cards by Monday.",
  ].join("\n"),
  {
    summary: "Saved cards are behind the flag; Apple Pay is in review; a Safari cart bug needs looking at.",
    attendees: ["Alex Rivera", "Sam Ortiz", "Priya Nair"],
    commitments: [
      { owner: "Sam Ortiz", text: "Review the order summary PR", due: isoIn(1), line: 2 },
      { owner: "Priya Nair", text: "Send two Safari cart reports to Radar", due: isoIn(-3), line: 3 },
      { owner: "Alex Rivera", mine: true, text: "Decide the date of the 10% rollout once the flag wiring lands", due: null, line: 4 },
      { owner: "Alex Rivera", mine: true, text: "Write the release note for saved cards", due: isoIn(2), line: 6 },
    ],
    decisions: [{ title: "The funnel dashboard waits for the server-side events", why: "Client events undercount Safari", line: 5 }],
  },
);
meeting(
  1,
  "Search revamp sync",
  [
    "Alex: Facets are close. Do out-of-stock variants count?",
    "Dana: Merchandising wants them greyed out, not hidden.",
    "Alex: I'll answer the facets question in Radar's inbox today.",
    "Dana: I'll send the synonym list for the top 200 searches by Thursday.",
  ].join("\n"),
  {
    summary: "Facets are nearly done; out-of-stock variants and synonyms are open.",
    attendees: ["Alex Rivera", "Dana Kim"],
    commitments: [
      { owner: "Alex Rivera", mine: true, text: "Answer the facets question in Radar's inbox", due: isoIn(0), line: 3 },
      { owner: "Dana Kim", text: "Send the synonym list for the top 200 searches", due: isoIn(2), line: 4 },
    ],
    learned: [{ about: "search-engine", claim: "Merchandising wants out-of-stock variants greyed out, not hidden.", line: 2 }],
  },
);

// Slack and Intercom, connected earlier in the week (fake tokens in the home's file vault: nothing here calls either),
// and two messages Radar wrote that wait for the person's OK before anyone else reads them.
const sc = { db, home, cfg, log, actor: LEAD };
for (const [id, secret, account, days] of [
  ["slack", "SLACK_BOT_TOKEN", "@radar in Acme", 5],
  ["intercom", "INTERCOM_TOKEN", "Acme Support (as Alex Rivera)", 4],
] as const) {
  at(ago(days * DAY));
  setSecret({ db, home }, PERSON, secret, `demo-${id}-token-not-real`);
  services.upsert(db, {
    id,
    status: "connected",
    account,
    last_ok_at: ago(20 * MIN),
    last_error: null,
    last_polled_at: ago(20 * MIN),
    settings: "{}",
    updated_at: ago(days * DAY),
  });
}
const sendAs = (id: string, verb: string) => {
  const s = serviceById(id, cfg);
  const act = s?.actions?.find((a) => a.verb === verb);
  if (!s || !act) throw new Error(`no ${id} ${verb}`);
  return [s, act] as const;
};
at(ago(40 * MIN));
hold(sc, ...sendAs("intercom", "reply"), {
  target: "a reply to the customer in Intercom conversation 2149",
  text: "Thanks for the details, Jordan. We found it: on Safari, the cart cookie wasn't sent back after the 3-D Secure check, so the page started a new cart. A fix is in progress, and your order went through once. Until it ships, Chrome or the app keeps the cart.",
  payload: { id: "2149" },
  context: "Jordan Lee: I paid, got sent back to the shop and my cart was empty. Did the payment go through?",
  link: "https://app.intercom.com/a/inbox/acme/inbox/conversation/2149",
  why: "The researcher on the Safari cart bug confirmed the cause; this tells the customer and checks their order.",
});
at(ago(25 * MIN));
hold(sc, ...sendAs("slack", "reply"), {
  target: "a reply in #shop-dev on Slack",
  text: "Apple Pay (#141) is approved and green, so it's in once Alex merges it today. The order summary (#142) has one review thread left. The 10% rollout starts once the flag wiring lands, likely tomorrow.",
  payload: { channel: "C0DEMO1", thread: "1765200000.000100" },
  context: "Sam Ortiz: @radar where are we with checkout v2? Support keeps asking when Apple Pay is live.",
  link: "https://acme.slack.com/archives/C0DEMO1/p1765200000000100",
  why: "Sam asked in #shop-dev; this answers from the checkout stream's state.",
});

// The company's Forgejo, connected with a token (fake, in the file vault): the infra repo's host.
at(ago(9 * DAY));
setSecret({ db, home }, PERSON, "FORGE_TOKEN_GIT_EXAMPLE_COM", "demo-forgejo-token-not-real");
patchConfig(home, { forges: [{ host: "git.example.com", kind: "forgejo", secret: "FORGE_TOKEN_GIT_EXAMPLE_COM" }] });

// The lead's latest moves, so Radar reads as at work.
at(ago(4 * MIN));
tell(db, LEAD, typo.id, "Keep the eval script's query set fixed so the recall numbers stay comparable.");
// The autonomy-1 batch waiting for the person (the conductor's drive pass files it).
at(ago(45 * MIN));
driveTick({ db, cfg: loadConfig(home), log });

// This morning's talk with Radar, as Claude Code writes its session log. It lives under <home>/claude: start the UI
// with CLAUDE_CONFIG_DIR=<home>/claude for the Radar panel to read it (the person's own ~/.claude is never touched).
{
  const sid = "4b7d2c9e-1f3a-4e8b-9a6d-5c2e8f1b7a30";
  const dir = join(ROOT, "claude", "projects", ROOT.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const lines: object[] = [];
  let k = 0;
  const line = (t: number, role: "user" | "assistant", content: unknown) =>
    lines.push({
      type: role,
      sessionId: sid,
      cwd: ROOT,
      timestamp: new Date(t).toISOString(),
      uuid: `m${++k}`,
      message: { role, content },
    });
  const toolUse = (t: number, cmd: string, out: string, text?: string) => {
    const id = `toolu_${k + 1}`;
    line(t, "assistant", [...(text ? [{ type: "text", text }] : []), { type: "tool_use", id, name: "Bash", input: { command: cmd } }]);
    line(t + 4_000, "user", [{ type: "tool_result", tool_use_id: id, content: out }]);
  };
  const t0 = ago(70 * MIN);
  line(t0, "user", "Morning. Where are we with checkout v2?");
  toolUse(
    t0 + 20_000,
    "radar stream show checkout",
    `checkout: 9 of 16 done, 2 running (${flag.id} on this machine, ${declined.id} on mac-mini), 2 waiting on you`,
  );
  line(t0 + 60_000, "assistant", [
    {
      type: "text",
      text: `Checkout v2 is past halfway: 9 of 16 done.\n\n- **Apple Pay** (#141) is approved and green: yours to merge.\n- **Order summary** (#142): round 1 fixed the e2e selector; Sam then asked for quantity 0 to remove the line, so round 2 is queued.\n- **Flag wiring** (${flag.id}) is running here; the 10% rollout and the funnel dashboard are chained behind it.\n- The webhook load test parked after three tries at p95 ≈ 800 ms. I'd profile the order insert before trying again.`,
    },
  ]);
  line(t0 + 6 * MIN, "user", "Merging Apple Pay now. Profile the webhook first, then retry the load test.");
  at(t0 + 6 * MIN + 34_000);
  const prof = createTicket(db, LEAD, {
    title: "Profile the payment webhook's order insert under load",
    repo: "shop",
    role: "researcher",
    parent: epicCheckout.id,
    blockedBy: [created["Payment webhook: make order creation idempotent on event id"] as string],
    brief:
      "The load test parked at p95 ≈ 800 ms. Find where the time goes in the webhook's order insert (locks, the stock update, the email enqueue) before anyone retries it.",
  });
  relate(db, LEAD, prof.id, loadTest.id, "blocks");
  toolUse(
    t0 + 6 * MIN + 30_000,
    `radar new "Profile the payment webhook's order insert" --repo shop --role researcher --stream checkout`,
    `filed ${prof.id} (todo)`,
    "Filing the profiling pass first, then I'll put the load test back behind it.",
  );
  line(t0 + 7 * MIN + 30_000, "assistant", [
    {
      type: "text",
      text: `Done: the load test goes back on the queue behind it, so it retries only once there's a fix to test.\n\nOne thing needs you: the facets worker asks whether out-of-stock variants count toward the totals. I recommend counting only what's in stock; it's in your inbox.`,
    },
  ]);
  for (const l of lines) writeFileSync(join(dir, `${sid}.jsonl`), `${JSON.stringify(l)}\n`, { flag: "a" });
  // What `radar lead` records when it starts a conversation (src/lead/sessions.ts).
  db.prepare("INSERT INTO job_runs (job, at, status, note) VALUES ('lead-session', ?, 'ok', ?)").run(
    t0 - 30_000,
    JSON.stringify({ id: sid, resumed: false, harness: "claude", route: R.opus }),
  );
}

// The mini's last hour, a sample a minute (its polls carry them), and this machine's too (the UI samples it live).
const GB = 1e9;
for (let i = 60; i >= 0; i--) {
  const t = ago(i * MIN + 5_000);
  at(t);
  const busy = 38 + 22 * Math.sin(i / 7) + between(-6, 6);
  const v: Vitals = {
    at: t,
    cpu: Math.max(4, busy),
    cores: 12,
    mem: { used: (19 + 3 * Math.sin(i / 11) + between(-0.5, 0.5)) * GB, total: 32 * GB },
    disk: { used: 318 * GB + (60 - i) * 0.05 * GB, total: 994 * GB, free: 676 * GB - (60 - i) * 0.05 * GB, min: 20 * 2 ** 30 },
    load: [3.1, 2.8, 2.4],
    uptime: 9 * DAY + (60 - i) * 60,
    docker: { used: 31 * GB, free: 676 * GB, max: 80 * GB, floor: 10 * GB, at: t },
    prunes: [],
  };
  recordVitals(db, "mac-mini", v);
  // This machine's last sample is stamped a little ahead, so the UI's own sampling (every 20 s) doesn't replace it
  // with whatever the machine taking the screenshots happens to be doing.
  const lt = i === 0 ? NOW + 8 * MIN : t;
  const lv: Vitals = {
    ...v,
    at: lt,
    cpu: Math.max(6, 44 + 16 * Math.sin(i / 5) + between(-8, 8)),
    cores: 10,
    load: [5.2, 4.8, 4.1],
    mem: { used: (37 + 2 * Math.sin(i / 9)) * GB, total: 68.7 * GB },
    disk: { used: 412 * GB, total: 994 * GB, free: 582 * GB, min: 20 * 2 ** 30 },
    docker: null,
  };
  at(lt);
  recordVitals(db, "local", lv);
}
// Workflows: reports (started by a ticket labelled report) go through triage, then a fix or an answer; a feature is
// built, then its docs (a workflow of its own) and a phone check at once, then the person says whether it ships.
at(ago(14 * DAY));
saveWorkflow(
  db,
  home,
  PERSON,
  "report-to-fix",
  {
    title: "A customer report, triaged, then fixed or answered",
    about: "Every support report gets a cheap read first: most are questions or noise, and only bugs reach a coder.",
    goal: {
      about: "Reports end fixed or answered, and only real bugs reach a coder.",
      metric: { name: "fixed or answered", ends: ["fixed", "answered"], want: "high", target: 0.8 },
    },
    nodes: {
      start: { type: "core/start@1" },
      "on-report": {
        type: "core/event@1",
        params: { event: "radar.ticket.created", where: "'report' in event.data.labels", title: "{event.data.title}", max: 20 },
      },
      triage: {
        type: "core/agent@1",
        title: "Triage",
        params: {
          title: "Triage: {run.title}",
          repo: null,
          role: "researcher",
          brief: "Read the report, reproduce it if you can, and decide what it is.",
        },
        outcomes: ["bug", "question", "noise"],
        outputs: { severity: { type: "text" } },
        after: ["start.fired", "on-report.fired"],
      },
      fix: {
        type: "core/agent@1",
        title: "Fix",
        params: { title: "Fix ({triage.severity}): {run.title}", repo: "shop" },
        policy: { retry: { max: 1, on: ["cancelled"] } },
        after: ["triage.bug"],
      },
      answer: { type: "core/agent@1", title: "Answer", params: { title: "Answer: {run.title}", repo: null }, after: ["triage.question"] },
    },
    ends: {
      fixed: ["fix.done"],
      answered: ["answer.done"],
      closed: ["triage.noise", "answer.cancelled"],
      dropped: ["fix.cancelled"],
      unclear: ["triage.done", "triage.cancelled", "triage.no-output"],
    },
  },
  { why: "support reports were going straight to the coder, and most weren't bugs" },
);
saveWorkflow(
  db,
  home,
  PERSON,
  "docs-update",
  {
    title: "The docs for a change",
    nodes: {
      start: { type: "core/start@1" },
      write: {
        type: "core/agent@1",
        title: "Write the docs",
        params: { title: "Docs: {run.title}", repo: "docs" },
        after: ["start.fired"],
      },
    },
    ends: { documented: ["write.done"], skipped: ["write.cancelled"] },
  },
  { why: "every shipped feature needs its docs page" },
);
saveWorkflow(
  db,
  home,
  PERSON,
  "ship-feature",
  {
    title: "A feature, built and documented",
    nodes: {
      start: { type: "core/start@1" },
      build: { type: "core/agent@1", title: "Build", params: { title: "Build: {run.title}", repo: "shop" }, after: ["start.fired"] },
      finish: {
        type: "core/group@1",
        title: "Docs and a phone check",
        after: ["build.done"],
        nodes: {
          docs: { type: "core/workflow@1", params: { workflow: "docs-update" } },
          phone: { type: "core/agent@1", params: { title: "Check {run.title} on a phone", repo: null } },
          both: {
            type: "core/switch@1",
            params: {
              cases: [{ outcome: "dropped", when: "docs.outcome != 'documented' or phone.outcome != 'done'" }],
              otherwise: "ready",
            },
            after: ["docs.documented", "docs.skipped", "docs.stuck", "docs.stopped", "phone.done", "phone.cancelled"],
            join: "all",
          },
        },
        exits: { ready: ["both.ready"], dropped: ["both.dropped"] },
      },
      ship: {
        type: "core/ask@1",
        title: "Ship it?",
        params: {
          question: "Ship {run.title}?",
          why: "Its docs are written and it works on a phone.",
          options: [
            { outcome: "ship", choice: "Ship it" },
            { outcome: "hold", choice: "Hold it for now" },
          ],
          recommend: "ship",
        },
        after: ["finish.ready"],
      },
    },
    ends: {
      shipped: ["ship.ship"],
      held: ["ship.hold", "ship.answered", "ship.withdrawn", "ship.timed-out"],
      dropped: ["build.cancelled", "finish.dropped"],
    },
  },
  { why: "a feature isn't shipped until its docs are" },
);
const flowCtx = { db, home, wc: { db, home, cfg, log } };
/** A run's waiting agent node hands back, as its worker would with `radar done --handoff`. */
const flowHandBack = (run: string, handoff: string) => {
  const id = flowExecs.runningOf(db, run).find((e) => e.job.ticket)?.job.ticket as string;
  const { epoch } = claim(db, "conductor", id, `demo-${id}`, cfg.leaseMs);
  finish({ db, home, cfg, log }, `agent:worker-${id}`, id, epoch, "review", { handoff });
  advanceAll(flowCtx);
};
/** A report that went all the way: triaged as `kind`, then fixed or answered. */
const finishedReport = (daysAgo: number, title: string, kind: "bug" | "question", triage: string, done: string) => {
  at(ago(daysAgo * DAY));
  const r = startRun(flowCtx, PERSON, "report-to-fix", { title, repo: "shop" });
  at(ago(daysAgo * DAY - 40 * MIN));
  flowHandBack(r.id, `${triage}\n\n\`\`\`json\n{"severity": "${kind === "bug" ? "medium" : "none"}"}\n\`\`\`\n\nResult: ${kind}`);
  at(ago(daysAgo * DAY - 3 * HOUR));
  const work = flowExecs.runningOf(db, r.id).find((e) => e.job.ticket)?.job.ticket as string;
  flowHandBack(r.id, done);
  // Work in a repo waits in review until the person approves it, as it would after the review gate.
  if (getTicket(db, work)?.status === "review") {
    at(ago(daysAgo * DAY - 4 * HOUR));
    setStatus(db, PERSON, work, "done");
    advanceAll(flowCtx);
  }
};
finishedReport(
  12,
  "Order emails land in spam",
  "bug",
  "Reproduced: the order email's sender isn't in the shop domain's SPF record.",
  "Added the mail provider to SPF and DKIM; a test order lands in the inbox.",
);
finishedReport(
  9,
  "How do I download all my invoices?",
  "question",
  "A question: invoices are under Account, Orders, one at a time.",
  "Answered: Account, Orders, then Download all, which gives one PDF per order.",
);
finishedReport(
  6,
  "Bundle discount not applied",
  "bug",
  "Reproduced: the bundle rule skips products on sale (pricing/bundles.ts:88).",
  "Fixed: sale items count toward a bundle; two tests cover it.",
);
finishedReport(
  3,
  "Can I pay by bank transfer?",
  "question",
  "A question about payment methods.",
  "Answered: yes, for orders over 200; the steps are in the reply.",
);

// A plugin someone added: the test suite's fictional demo-video, which needs programs this machine may not have.
cpSync(resolve(import.meta.dirname, "..", "..", "test", "fixtures", "plugins", "demo-video"), join(ROOT, "plugins", "demo-video"), {
  recursive: true,
});

// A starter, saved as it ships: the weekly review.
const weekly = starter("weekly-review");
if (weekly) saveWorkflow(db, home, PERSON, "weekly-review", weekly.doc, { why: "a Monday look back, from the starter" });

at(ago(9 * HOUR));
const noise = startRun(flowCtx, PERSON, "report-to-fix", {
  title: "Prices show twice on mobile",
  brief: "From support: a screenshot of a product page.",
  repo: "shop",
});
at(ago(8 * HOUR));
flowHandBack(
  noise.id,
  'The screenshot is from a browser extension that injects a price comparison: the page renders one price.\n\n```json\n{"severity": "none"}\n```\n\nResult: noise',
);
at(ago(5 * HOUR));
const bug = startRun(flowCtx, PERSON, "report-to-fix", {
  title: "Coupon codes rejected at checkout",
  brief: "Three customers since Monday.",
  repo: "shop",
});
at(ago(4 * HOUR));
flowHandBack(
  bug.id,
  'Reproduced: a code with a lowercase letter fails the uppercase-only check added last week (checkout/coupon.ts:41).\n\n```json\n{"severity": "high"}\n```\n\nResult: bug',
);
at(ago(40 * MIN));
startRun(flowCtx, PERSON, "report-to-fix", { title: "Can I change my delivery address after ordering?", repo: "shop" });
at(ago(3 * HOUR));
startRun(flowCtx, PERSON, "ship-feature", {
  title: "Saved carts",
  brief: "Signed-in shoppers keep their cart across devices.",
  repo: "shop",
});

// The running workers' last heartbeats.
at(ago(15_000));
for (const w of live) heartbeat(db, w.id, getTicket(db, w.id)?.claim_epoch as number, cfg.leaseMs);
minePoll(ago(8_000));

setClock(null);
db.close();
// Marks it a demo home: scripts/docs/demo-scenes.ts changes no other.
writeFileSync(join(ROOT, ".demo-home"), "");
const n = (sql: string) => (openDb(home.db).prepare(sql).get() as { n: number }).n;
console.log(
  `demo home ready at ${ROOT}: ${n("SELECT COUNT(*) AS n FROM tickets")} tickets, ${n("SELECT COUNT(*) AS n FROM requests")} model requests, ${n("SELECT COUNT(*) AS n FROM events")} events`,
);
