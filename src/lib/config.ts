// Settings, from <home>/config.json merged over defaults. Every setting this Radar knows is checked when loaded, and a bad
// one fails loudly. Reading and writing differ on a setting it doesn't know: a newer Radar (or another branch) may have
// written it while this one runs, so a read passes it over and a write keeps it in the file; a write never adds one.

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CatalogSettings, type ForgeHost, forgeProblem, validateCatalog, validateRoutes } from "./config-sections.ts";
import type { Home } from "./home.ts";
import { type Budget, DEFAULT_BUDGET } from "./hygiene.ts";

/** A harness's name, as src/harness/registry.ts lists them (claude, pi, codex). */
export type HarnessName = string;
export type Tier = "frontier" | "small";

/** An MCP server the person connected (src/services/custom.ts): a hosted one by its URL, or a local one by its command.
 *  It signs in with nothing, with a secret from Radar's vault sent as a header, or with OAuth the agent runs itself. */
export type McpServerDef = {
  name: string;
  url?: string;
  command?: string[];
  /** none (default for a local command), header (a vault secret as a header: default when `secret` is set), oauth. */
  auth?: "none" | "header" | "oauth";
  /** The vault name of the secret (a hosted server's header value; a local server gets it as an environment variable
   *  of the same name). */
  secret?: string;
  /** The header the secret goes in, and what precedes it. Default: Authorization, "Bearer ". */
  header?: string;
  prefix?: string;
  /** The roles that get its tools. Default: the lead. */
  roles?: string[];
  /** A regular expression for the tools that only read (recorded as reads; the only ones allowed when it's set to
   *  read-only). Default: tools named get, list, search, find, read, fetch, query… after any `<name>-` prefix. */
  reads?: string;
  doc?: string;
};

export const MCP_NAME = /^[a-z][a-z0-9-]{0,30}$/;

/** What may start a shepherd round on a PR (`prShepherdOn`, and each PR's own list). `behind`: a base that must be up to
 *  date to merge has moved on, with no conflict; off by default, since a merge queue or a host's own update does it. */
export const SHEPHERD_TRIGGERS = ["reviews", "checks", "conflicts", "behind"] as const;
export type ShepherdTrigger = (typeof SHEPHERD_TRIGGERS)[number];

/** `v` as a list of shepherd triggers, in SHEPHERD_TRIGGERS' order, or a ConfigError naming `what`: a list (or a
 *  comma-separated string) of at least one of them. */
export function shepherdTriggers(v: unknown, what: string): ShepherdTrigger[] {
  const list =
    typeof v === "string"
      ? v
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean)
      : v;
  const bad = `${what} is a list of one or more of ${SHEPHERD_TRIGGERS.join(", ")} (to spend nothing on a PR, turn shepherding off)`;
  if (!Array.isArray(list) || !list.length || !list.every((x) => SHEPHERD_TRIGGERS.includes(x as ShepherdTrigger)))
    throw new ConfigError(bad);
  return SHEPHERD_TRIGGERS.filter((t) => list.includes(t));
}

export type Config = {
  /** Most workers running at once, across all repos (each repo is also capped by its pool size). */
  maxWorkers: number;
  /** Which agent harness runs Radar's agents: claude (Claude Code), pi (any model provider, or a server you run),
   * codex (Codex) or grok (Grok Build). auto takes the first installed: pi, then Claude Code, then Codex, then Grok Build. Set it with
   * `radar init --harness <name>`. When `routes` is set, it decides instead. */
  harness: "auto" | HarnessName;
  /** headless: a worker runs to completion and its tab shows each step as it happens (default; never waits on a
   * prompt nobody is there to answer). interactive: the agent's own terminal UI, which you can steer. */
  workerMode: "headless" | "interactive";
  /** The model each tier uses on each harness. An empty string means the harness's own default. pi takes
   * `provider/model` (e.g. anthropic/claude-sonnet-4-5, openai/gpt-5); Claude Code takes opus, sonnet, haiku or an id. */
  models: Record<HarnessName, Record<Tier, string>>;
  /** Which model runs each role, best first, with fallback: {"coder": ["claude:opus", "pi:openrouter/…"], "*": […]}.
   *  `*` covers every role not named. Empty: `harness` and `models` decide (src/harness/routes.ts). */
  routes: Record<string, string[]>;
  /** Which harnesses, connections, models and effort levels may be used, and what each connection may spend
   *  (src/harness/catalog.ts). Empty: everything installed, with hosted catalogs opt-in. */
  catalog: CatalogSettings;
  /** Whether agents may add AI attribution (Co-Authored-By trailers, "Generated with" lines) to commits and PRs. Off by
   * default: the work is yours. */
  attribution: boolean;
  /** The voice Radar speaks in as itself (a voice's name); its card goes to the roles that talk with you. */
  selfVoice: string;
  /** The web UI: which style (design tokens) it wears, and the port `radar ui` listens on (127.0.0.1 only). */
  uiStyle: string;
  uiPort: number;
  /** The style anything made for people to read wears (pages, reports, charts, slides): a style's name (src/styles/). */
  outputStyle: string;
  /** Where worker machines reach this one (`radar hub`, src/node/hub.ts): the port it listens on (TLS, every
   *  interface), and the URL a join code carries ("" = this machine's first network address). */
  hubPort: number;
  hubUrl: string;
  /** On a worker machine (`radar node run`): how many days it keeps its runs' logs before pruning them. Long enough to
   *  look into last week's run; short enough that a leaked secret doesn't sit on another machine's disk for months. */
  nodeLogDays: number;
  /** Jobs the conductor runs on a schedule (no daemons: they run from the conductor's tab). */
  schedule: { job: "sleep"; everyHours: number }[];
  /** How long a claim lasts without a heartbeat. */
  leaseMs: number;
  heartbeatMs: number;
  /** How often the conductor looks at the queue. */
  tickMs: number;
  /** Failed starts before a ticket parks in backlog for a human. */
  maxAttempts: number;
  /** First retry delay after a failed start; doubles each attempt. */
  retryBaseMs: number;
  /** How long a worker's pane stays open after a clean hand-back (its handoff tells the story). */
  tabGraceMs: number;
  /** How long it stays after a failure, so you can read what went wrong. */
  failedTabGraceMs: number;
  /** Herdr workspace that holds Radar's tabs. */
  workspace: string;
  budget: Budget;
  /** Package registries that need credentials, and where Radar gets each token (a command it runs, or an environment
   * variable). Only the command is stored, never the token. Managed with `radar registry`. */
  registries: { host: string; tokenCommand?: string[]; tokenEnv?: string; tokenSecret?: string }[];
  /** MCP servers you connected, beside the built-in services (Linear): each is a service its roles get the tools of.
   *  Managed with `radar mcp`. Only a secret's vault name is stored, never the secret. */
  mcpServers: McpServerDef[];
  /** Git hosts Radar opens and follows pull requests on besides github.com (a GitHub Enterprise server, Forgejo, Gitea,
   *  GitLab), and which gh account to use where you have several. Managed with `radar forge` or the Git hosts page.
   *  Only a token's vault name is stored, never the token. */
  forges: ForgeHost[];
  /** Where git hosts send webhooks (plain HTTP, every interface; the conductor listens only once a host has one set up
   *  with `radar forge hook`). Each delivery must be signed with that host's secret. 0 turns it off. */
  hookPort: number;
  /** Agents start from an allowlist of environment variables (paths, locale, toolchains), never a copy of yours, so
   * tokens your shell exports don't reach them. Names listed here are passed through as well. */
  agentEnvPass: string[];
  /** The vault secret holding a read-only GitHub token for agents (a fine-grained token). When it's in the vault, every
   * agent's `gh` and git over HTTPS to github.com use it instead of your own login, so nothing an agent runs can write
   * to GitHub. Empty: agents get no GitHub token from Radar. */
  agentGithubToken: string;
  /** How long a run on a small model may last before Radar stops it and moves the ticket to a frontier model
   * (src/conductor/small.ts). 0: no limit. */
  smallRunMinutes: number;
  /** Minutes a worker's agent may go silent (no output, no tool call) before Radar stops it and its ticket goes back to
   * the queue, as a failed attempt; after it has handed back, minutes it may linger before it's stopped and its hand-back
   * goes on. Catches a hung tool, a retry loop, or an agent sitting at a prompt. 0: never. */
  workerIdleMinutes: number;
  /** Minutes one tool call may run (a build, a test suite) before Radar stops the worker, its ticket back on the queue
   * as a failed attempt. While a call runs the agent may be silent: workerIdleMinutes doesn't count it. Needs a harness
   * that reports each call's result; one that can't gets workerIdleMinutes alone. 0: never. */
  workerToolMinutes: number;
  /** How the lead hears that workers finished, failed, parked, asked or hit a guardrail. Always: with your next message
   * and as each of its turns ends (src/lead/wake.ts); a pi lead also wakes itself when idle. watch: for a lead that can't
   * (Claude Code, Codex), once news has waited 30 seconds, one `[conductor] …` line typed into its tab (only when it's
   * idle and the input box is empty). quiet: never typed. ("nudge" also means watch.) */
  leadWake: "watch" | "quiet";
  /** Your time zone, when the system's is wrong (an OS that hasn't caught up with a rule change): an IANA name
   *  (America/Vancouver) or a fixed offset (-07:00). Empty: the system clock. */
  timeZone: string;
  /** At most one nudge per this many ms. */
  leadWakeEveryMs: number;
  /** How long a worker's ask waits for the lead before it goes on to you (src/inbox/asks.ts); 0 sends every ask to you. */
  askLeadMs: number;
  /** How far Radar drives General's work, and every stream's that has no level of its own (src/tasks/autonomy.ts):
   *  0 off (only you queue work), 1 ask (the lead's batches wait for your yes), 2 queue (the lead queues its own planned
   *  work), 3 plan (a starved stream gets a plan pass, which queues its next batch without the lead). 4 (drive) isn't
   *  built yet. */
  autonomy: number;
  /** The ceiling on every stream's level unless the stream has its own (0-4). Only you change it. */
  autonomyMax: number;
  /** You set General's level (and the default's): the lead may lower it, not raise it, until you unpin it. Only you
   *  change it. */
  autonomyPinned: boolean;
  /** General's hold (src/tasks/autonomy.ts): while set, no new work in General starts and the lead can't queue work
   *  there; rounds on open PRs still run unless `all`. Set with `radar stream hold general --why "…" [--all]`, ended
   *  with `radar stream resume general`; null: not held. `by`: who held it. */
  generalHold: { why: string; since: number; until: number | null; all?: boolean; by?: string | null } | null;
  /** Pull requests (needs the GitHub CLI, logged in). watch: the conductor follows Radar's own PRs (its branches in
   * your repos, and any you hand it with `radar pr adopt`) and PRs where your review is requested. off: it doesn't. */
  prWatch: "watch" | "off";
  /** What a PR's worker may do on GitHub by itself, only ever on its own PR. push-reply: push fixes and rebases
   * (--force-with-lease), reply to and resolve review threads, comment, rerun failed CI. push: push only; replies
   * are drafted for you. none: nothing outward (not even opening the PR); the worker prepares it and says so in its
   * handoff. Approving and merging are always yours. Default push-reply: the whole loop runs without stopping, and a
   * person's thread is still only ever replied to, never resolved. */
  prPowers: "push-reply" | "push" | "none";
  /** What happens to a worker's code once the review gate passes: its PR opens ready for review (onto the default
   *  branch, or the branch it's stacked on), opens as a draft, or waits in the person's inbox (off). Needs prPowers. */
  prOpen: "ready" | "draft" | "off";
  /** Whether a PR Radar opens (or adopts) starts shepherded: on, a round runs whenever it needs work (a failing check,
   *  a conflict, a review thread); off, Radar keeps reading it and shows what it waits on, but spends no workers on it
   *  until it's switched on (`radar pr shepherd on`, the PRs page). Each PR keeps its own switch; this is only where
   *  new ones start. PRs that ask for your review are `prReviews`. */
  prShepherd: "on" | "off";
  /** What starts a shepherd round on a PR Radar shepherds: `reviews` (unresolved review threads and requested
   *  changes), `checks` (failing CI checks), `conflicts` (merge conflicts with the base, and being behind a base that
   *  must be up to date). A finding of a kind left out is shown, and nothing is spent on it: no round, step-back or
   *  ask. Each PR may have its own list (`radar pr shepherd on <pr> --on …`, the PRs page); this is the default. */
  prShepherdOn: ShepherdTrigger[];
  /** Whether Radar asks a reviewer to look again at a shepherded PR once every change they requested is addressed
   *  (each of their threads fixed or answered, their review's points worked by a round that pushed): on, it re-requests
   *  their review with a short comment listing what changed, once per review of theirs; off, the PR waits for you to
   *  ask them. Needs prPowers push-reply. `radar pr rerequest` asks by hand either way. */
  prRerequest: "on" | "off";
  /** Whether a PR someone else opened that requests your review starts shepherded: draft, a reviewer drafts a review
   *  for you (posted only if postReviews says so); off, it's only read and shown. Separate from prShepherd: drafting
   *  reviews costs one run per PR, fix rounds on your own PRs cost many. Unset in config.json: off when prShepherd is
   *  off. */
  prReviews: "draft" | "off";
  /** What Radar does about a PR someone else opens that no person is asked to review or has reviewed (apps and teams
   *  don't count): request, it requests your review, so it's drafted like any that asks for yours (prReviews); off,
   *  nothing. Only PRs opened after it's switched on, by authors with standing in the repo, 15 minutes after they open,
   *  once each. `radar pr request-review` asks by hand either way. */
  prUnreviewed: "request" | "off";
  /** Reviews Radar writes for PRs you were asked to review: posted under your GitHub account (true), or kept as a
   * draft in your inbox until you choose "Post it" (false). */
  postReviews: boolean;
  /** How often the conductor reads the PRs it follows. */
  prPollMs: number;
  /** When services (Google Drive's meeting notes and the like) are read: weekdays as ISO numbers (1 = Monday), and the
   * local hours [from, to). The first read of a working day catches up on everything since the last one. */
  serviceHours: { days: number[]; from: number; to: number };
  /** on: a worker's code is reviewed (by the first two runnable configurations in the code-reviewer's routes; every finding verified) before it reaches
   * the person, and blocking findings go back as a round. off: it goes straight to review. */
  gate: "on" | "off";
  /** What the review gate reads on a hand-back after its first: the branch's whole change (`branch`), or only what
   *  changed since its last pass, with that pass's findings (`since-last-pass`). */
  gateScope: "branch" | "since-last-pass";
  /** PR labels that hold its step-back (blocked-upstream): while one is on, no step-back fires, and rounds count again
   *  from when it comes off. */
  stepBackSkip: string[];
};

export const DEFAULT_CONFIG: Config = {
  maxWorkers: 3,
  harness: "auto",
  routes: {},
  catalog: {},
  workerMode: "headless",
  models: { claude: { frontier: "opus", small: "haiku" }, pi: { frontier: "", small: "" } },
  attribution: false,
  selfVoice: "radar",
  uiStyle: "radar",
  uiPort: 7420,
  outputStyle: "radar",
  hubPort: 7421,
  hubUrl: "",
  nodeLogDays: 14,
  schedule: [{ job: "sleep", everyHours: 24 }],
  leaseMs: 5 * 60_000,
  heartbeatMs: 60_000,
  tickMs: 5_000,
  maxAttempts: 3,
  retryBaseMs: 30_000,
  tabGraceMs: 60_000,
  failedTabGraceMs: 15 * 60_000,
  workspace: "radar",
  budget: DEFAULT_BUDGET,
  registries: [],
  mcpServers: [],
  forges: [],
  hookPort: 7422,
  agentEnvPass: [],
  agentGithubToken: "GH_READ_TOKEN",
  smallRunMinutes: 25,
  workerIdleMinutes: 20,
  workerToolMinutes: 90,
  leadWake: "watch",
  timeZone: "",
  leadWakeEveryMs: 3 * 60_000,
  askLeadMs: 20 * 60_000,
  autonomy: 3,
  autonomyMax: 3,
  autonomyPinned: false,
  generalHold: null,
  prWatch: "watch",
  prPowers: "push-reply",
  prOpen: "ready",
  prShepherd: "on",
  prShepherdOn: ["reviews", "checks", "conflicts"],
  prRerequest: "on",
  prReviews: "draft",
  prUnreviewed: "off",
  postReviews: false,
  prPollMs: 60_000,
  serviceHours: { days: [1, 2, 3, 4, 5], from: 8, to: 18 },
  gate: "on",
  gateScope: "branch",
  stepBackSkip: [],
};

export class ConfigError extends Error {
  override name = "ConfigError";
}

const configPath = (h: Home) => join(h.root, "config.json");

/** Reloads `cfg` in place when config.json changed since `seen` (its mtime), so a long-running process follows a
 *  changed setting without a restart. A bad file is reported and the settings in use stay. Returns the mtime now. */
export function followConfig(h: Home, cfg: Config, seen: number, onError?: (e: Error) => void): number {
  let m = 0;
  try {
    m = statSync(configPath(h)).mtimeMs;
  } catch {
    return seen;
  }
  if (m === seen) return seen;
  try {
    Object.assign(cfg, loadConfig(h));
  } catch (e) {
    onError?.(e as Error);
  }
  return m;
}

const isSetting = (k: string) => Object.hasOwn(DEFAULT_CONFIG, k);

/** config.json as written, split into the settings this Radar knows and the ones it doesn't; null when there's none. */
function readFile(h: Home): { known: Partial<Config>; unknown: Record<string, unknown>; path: string } | null {
  const path = configPath(h);
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new ConfigError(`${path}: not valid JSON: ${(e as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError(`${path}: settings are a JSON object`);
  const entries = Object.entries(raw);
  return {
    known: Object.fromEntries(entries.filter(([k]) => isSetting(k))) as Partial<Config>,
    unknown: Object.fromEntries(entries.filter(([k]) => !isSetting(k))),
    path,
  };
}

/** The settings config.json has that this Radar doesn't know (a newer Radar's, or misspelt), for `radar doctor`. */
export function ignoredSettings(h: Home): string[] {
  return Object.keys(readFile(h)?.unknown ?? {});
}

const warned = new Set<string>();
/** Says once a process which settings it passes over: a long-running one reads the file often. */
function warnIgnored(path: string, keys: string[]): void {
  const said = `${path}\0${keys.join(",")}`;
  if (warned.has(said)) return;
  warned.add(said);
  process.stderr.write(
    `radar: ${path} has ${keys.length > 1 ? "settings" : "a setting"} this Radar doesn't know, passed over: ${keys.join(", ")} (a newer Radar wrote ${keys.length > 1 ? "them" : "it"}, or ${keys.length > 1 ? "they're" : "it's"} misspelt: radar doctor)\n`,
  );
}

export function loadConfig(h: Home): Config {
  const f = readFile(h);
  if (!f) return DEFAULT_CONFIG;
  const ignored = Object.keys(f.unknown);
  if (ignored.length) warnIgnored(f.path, ignored);
  const c = { ...DEFAULT_CONFIG, ...f.known } as Config;
  // prReviews unset: it follows prShepherd.
  if (f.known.prReviews === undefined) c.prReviews = c.prShepherd === "off" ? "off" : "draft";
  return validate(c, f.path);
}

/** Why an MCP server entry can't be used, or null. */
export function mcpProblem(m: McpServerDef): string | null {
  if (!m || typeof m !== "object") return "each is {name, url | command, …}";
  if (typeof m.name !== "string" || !MCP_NAME.test(m.name))
    return `${JSON.stringify(m.name)}: a name is lowercase letters, digits and dashes`;
  const at = `${m.name}:`;
  if (Boolean(m.url) === Boolean(m.command)) return `${at} give a url (a hosted server) or a command (a local one), not both`;
  if (m.url !== undefined) {
    let u: URL;
    try {
      u = new URL(m.url);
    } catch {
      return `${at} ${m.url} isn't a URL`;
    }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local))
      return `${at} a hosted server's URL is https (http only on this machine)`;
    if (u.username || u.password) return `${at} no credentials in the URL: put the token in the vault and name it with secret`;
  }
  if (m.command !== undefined && !(Array.isArray(m.command) && m.command.length && m.command.every((x) => typeof x === "string" && x)))
    return `${at} command is an argv list, e.g. ["npx", "-y", "some-mcp-server"]`;
  if (m.auth !== undefined && !["none", "header", "oauth"].includes(m.auth)) return `${at} auth is none, header or oauth`;
  if (m.auth === "oauth" && !m.url) return `${at} oauth is for a hosted server (a url)`;
  if (m.secret !== undefined && !(typeof m.secret === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(m.secret)))
    return `${at} secret is a vault name, like NOTION_MCP_TOKEN`;
  if ((m.auth ?? (m.secret ? "header" : "none")) === "header" && !m.secret)
    return `${at} auth header needs secret: the vault name of the token`;
  if (m.header !== undefined && !(typeof m.header === "string" && /^[A-Za-z0-9-]+$/.test(m.header)))
    return `${at} header is a header name, like Authorization or X-Api-Key`;
  if (m.prefix !== undefined && typeof m.prefix !== "string") return `${at} prefix is text, like "Bearer "`;
  if (
    m.roles !== undefined &&
    !(Array.isArray(m.roles) && m.roles.length && m.roles.every((r) => typeof r === "string" && /^[a-z][a-z0-9-]*$/.test(r)))
  )
    return `${at} roles is a list of role names, like ["lead"]`;
  if (m.reads !== undefined) {
    try {
      new RegExp(m.reads);
    } catch {
      return `${at} reads isn't a regular expression`;
    }
  }
  if (m.doc !== undefined && typeof m.doc !== "string") return `${at} doc is text`;
  return null;
}

function validate(c: Config, where: string): Config {
  const posInt = (k: keyof Config) => {
    const v = c[k];
    if (!Number.isInteger(v) || (v as number) < 1) throw new ConfigError(`${where}: ${k} must be a positive integer`);
  };
  for (const k of [
    "maxWorkers",
    "leaseMs",
    "heartbeatMs",
    "tickMs",
    "maxAttempts",
    "retryBaseMs",
    "tabGraceMs",
    "failedTabGraceMs",
    "leadWakeEveryMs",
    "prPollMs",
  ] as const)
    posInt(k);
  if (!Number.isInteger(c.askLeadMs) || c.askLeadMs < 0)
    throw new ConfigError(`${where}: askLeadMs is milliseconds, 0 or more (0: asks go straight to you)`);
  if (!Number.isInteger(c.autonomyMax) || c.autonomyMax < 0 || c.autonomyMax > 4)
    throw new ConfigError(`${where}: autonomyMax is a level, 0 (off) to 4 (drive)`);
  if (!Number.isInteger(c.autonomy) || c.autonomy < 0 || c.autonomy > 4)
    throw new ConfigError(`${where}: autonomy is a level, 0 (off), 1 (ask), 2 (queue) or 3 (plan)`);
  if (c.autonomy > 3)
    throw new ConfigError(`${where}: autonomy ${c.autonomy} (drive) isn't built yet: 0 (off), 1 (ask), 2 (queue) or 3 (plan)`);
  if (typeof c.autonomyPinned !== "boolean") throw new ConfigError(`${where}: autonomyPinned is true or false`);
  const h = c.generalHold;
  if (
    h !== null &&
    (typeof h !== "object" ||
      typeof h.why !== "string" ||
      !Number.isInteger(h.since) ||
      (h.until !== null && h.until !== undefined && !Number.isInteger(h.until)) ||
      (h.all !== undefined && typeof h.all !== "boolean") ||
      (h.by !== undefined && h.by !== null && typeof h.by !== "string"))
  )
    throw new ConfigError(`${where}: generalHold is null or {why, since, until} (radar stream hold general --why "…")`);
  if (c.heartbeatMs * 2 > c.leaseMs) throw new ConfigError(`${where}: leaseMs must be at least twice heartbeatMs`);
  if (typeof c.selfVoice !== "string") throw new ConfigError(`${where}: selfVoice is a voice name ("" for none)`);
  if (typeof c.uiStyle !== "string" || !c.uiStyle) throw new ConfigError(`${where}: uiStyle is a style name`);
  if (typeof c.outputStyle !== "string" || !c.outputStyle) throw new ConfigError(`${where}: outputStyle is a style name`);
  if (!Number.isInteger(c.uiPort) || c.uiPort < 0 || c.uiPort > 65535)
    throw new ConfigError(`${where}: uiPort is a port number (0 = any free port)`);
  if (!Number.isInteger(c.hubPort) || c.hubPort < 0 || c.hubPort > 65535) throw new ConfigError(`${where}: hubPort is a port number`);
  if (!Number.isInteger(c.nodeLogDays) || c.nodeLogDays < 1)
    throw new ConfigError(`${where}: nodeLogDays is a whole number of days, at least 1`);
  if (typeof c.hubUrl !== "string" || (c.hubUrl && !/^https:\/\/[^\s/]+(:\d+)?\/?$/.test(c.hubUrl)))
    throw new ConfigError(`${where}: hubUrl is "" or https://<host>:<port>`);
  if (typeof c.attribution !== "boolean") throw new ConfigError(`${where}: attribution is true or false`);
  if (!["watch", "off"].includes(c.prWatch)) throw new ConfigError(`${where}: prWatch is watch or off`);
  if (!["push-reply", "push", "none"].includes(c.prPowers)) throw new ConfigError(`${where}: prPowers is push-reply, push or none`);
  if (!["on", "off"].includes(c.prShepherd)) throw new ConfigError(`${where}: prShepherd is on or off`);
  c.prShepherdOn = shepherdTriggers(c.prShepherdOn, `${where}: prShepherdOn`);
  if (!["on", "off"].includes(c.prRerequest)) throw new ConfigError(`${where}: prRerequest is on or off`);
  if (!["draft", "off"].includes(c.prReviews)) throw new ConfigError(`${where}: prReviews is draft or off`);
  if (!["request", "off"].includes(c.prUnreviewed)) throw new ConfigError(`${where}: prUnreviewed is request or off`);
  if (!["ready", "draft", "off"].includes(c.prOpen)) throw new ConfigError(`${where}: prOpen is ready, draft or off`);
  if (typeof c.postReviews !== "boolean") throw new ConfigError(`${where}: postReviews is true or false`);
  if ((c.leadWake as string) === "nudge") c.leadWake = "watch";
  if ((c.leadWake as string) === "off") c.leadWake = "quiet";
  if (typeof c.timeZone !== "string") throw new ConfigError(`${where}: timeZone is a zone name (America/Vancouver) or an offset (-07:00)`);
  if (c.timeZone) {
    try {
      Temporal.Now.zonedDateTimeISO(c.timeZone);
    } catch {
      throw new ConfigError(`${where}: timeZone ${c.timeZone} isn't a zone Radar knows (America/Vancouver, or an offset like -07:00)`);
    }
  }
  if (!["watch", "quiet"].includes(c.leadWake)) throw new ConfigError(`${where}: leadWake is watch or quiet`);
  if (!["headless", "interactive"].includes(c.workerMode)) throw new ConfigError(`${where}: workerMode is headless or interactive`);
  try {
    validateRoutes(c.routes);
    validateCatalog(c.catalog);
  } catch (e) {
    throw new ConfigError(`${where}: ${(e as Error).message}`);
  }
  if (typeof c.harness !== "string" || !/^(auto|[a-z][a-z0-9-]*)$/.test(c.harness))
    throw new ConfigError(`${where}: harness is auto or a harness's name (claude, pi, codex)`);
  if (typeof c.models !== "object" || c.models === null) throw new ConfigError(`${where}: models is {harness: {frontier, small}}`);
  for (const h of Object.keys(c.models))
    for (const t of ["frontier", "small"] as const)
      if (typeof c.models?.[h]?.[t] !== "string")
        throw new ConfigError(`${where}: models.${h}.${t} must be a string ("" = the harness default)`);
  if (
    !Array.isArray(c.schedule) ||
    !c.schedule.every((s) => s && s.job === "sleep" && typeof s.everyHours === "number" && s.everyHours > 0)
  )
    throw new ConfigError(`${where}: schedule is a list of {job: "sleep", everyHours: n}`);
  if (typeof c.workspace !== "string" || !c.workspace) throw new ConfigError(`${where}: workspace must be a string`);
  const b = c.budget as Budget;
  if (
    !b ||
    typeof b.minFreeGiB !== "number" ||
    b.minFreeGiB < 0 ||
    typeof b.minFreeInodePct !== "number" ||
    b.minFreeInodePct < 0 ||
    b.minFreeInodePct > 100
  )
    throw new ConfigError(`${where}: budget is {minFreeGiB >= 0, minFreeInodePct 0..100}`);
  for (const k of ["dockerMaxGB", "dockerTargetGB", "dockerMinFreeGB"] as const)
    if (b[k] !== undefined && (typeof b[k] !== "number" || b[k] < 0))
      throw new ConfigError(`${where}: budget.${k} is a number of GB, 0 or more (0: off)`);
  if (b.dockerMaxGB && b.dockerTargetGB !== undefined && b.dockerTargetGB > b.dockerMaxGB)
    throw new ConfigError(
      `${where}: budget.dockerTargetGB (${b.dockerTargetGB}) is what a prune brings Docker down to, so it can't be over dockerMaxGB (${b.dockerMaxGB})`,
    );
  if (
    !Array.isArray(c.registries) ||
    !c.registries.every(
      (r) =>
        r &&
        typeof r.host === "string" &&
        r.host &&
        ((Array.isArray(r.tokenCommand) && r.tokenCommand.length && r.tokenCommand.every((x) => typeof x === "string")) ||
          (typeof r.tokenEnv === "string" && r.tokenEnv) ||
          (typeof r.tokenSecret === "string" && r.tokenSecret)),
    )
  )
    throw new ConfigError(
      `${where}: registries is a list of {host, tokenCommand: [argv]}, {host, tokenSecret: "NAME"} or {host, tokenEnv: "VAR"}`,
    );
  if (!Array.isArray(c.mcpServers)) throw new ConfigError(`${where}: mcpServers is a list of MCP servers (radar mcp add)`);
  for (const m of c.mcpServers) {
    const why = mcpProblem(m);
    if (why) throw new ConfigError(`${where}: mcpServers: ${why}`);
  }
  if (new Set(c.mcpServers.map((m) => m.name)).size !== c.mcpServers.length)
    throw new ConfigError(`${where}: mcpServers: two have the same name`);
  if (!Number.isInteger(c.hookPort) || c.hookPort < 0 || c.hookPort > 65535)
    throw new ConfigError(`${where}: hookPort is a port number (0 = no webhooks)`);
  if (!Array.isArray(c.forges)) throw new ConfigError(`${where}: forges is a list of git hosts (radar forge add)`);
  for (const f of c.forges) {
    const why = forgeProblem(f);
    if (why) throw new ConfigError(`${where}: forges: ${why}`);
  }
  if (!Array.isArray(c.agentEnvPass) || !c.agentEnvPass.every((n) => typeof n === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)))
    throw new ConfigError(`${where}: agentEnvPass is a list of environment variable names`);
  if (typeof c.agentGithubToken !== "string" || !/^([A-Za-z_][A-Za-z0-9_]*)?$/.test(c.agentGithubToken))
    throw new ConfigError(`${where}: agentGithubToken is the name of a secret in Radar's vault (or empty)`);
  if (!Number.isInteger(c.smallRunMinutes) || c.smallRunMinutes < 0)
    throw new ConfigError(`${where}: smallRunMinutes is a whole number of minutes (0: no limit)`);
  if (!Number.isInteger(c.workerIdleMinutes) || c.workerIdleMinutes < 0)
    throw new ConfigError(`${where}: workerIdleMinutes is a whole number of minutes (0: never stop a silent worker)`);
  if (!Number.isInteger(c.workerToolMinutes) || c.workerToolMinutes < 0)
    throw new ConfigError(`${where}: workerToolMinutes is a whole number of minutes (0: never stop a long tool call)`);
  if (!["on", "off"].includes(c.gate)) throw new ConfigError(`${where}: gate is on or off`);
  if (!["branch", "since-last-pass"].includes(c.gateScope)) throw new ConfigError(`${where}: gateScope is branch or since-last-pass`);
  if (!Array.isArray(c.stepBackSkip) || !c.stepBackSkip.every((l) => typeof l === "string" && l.trim() !== ""))
    throw new ConfigError(`${where}: stepBackSkip is a list of PR labels`);
  const sh = c.serviceHours as Config["serviceHours"];
  if (
    !sh ||
    !Array.isArray(sh.days) ||
    !sh.days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7) ||
    !(Number.isInteger(sh.from) && Number.isInteger(sh.to) && sh.from >= 0 && sh.to <= 24 && sh.from < sh.to)
  )
    throw new ConfigError(`${where}: serviceHours is {days: [1..7, 1 = Monday], from: 0-23, to: 1-24}`);
  return c;
}

/** Applies `patch` to the current config, validates the result, writes config.json and returns it. A setting this
 *  Radar doesn't know is refused; one already in the file is kept as it is. */
export function patchConfig(h: Home, patch: Partial<Config>): { config: Config; changes: Record<string, [unknown, unknown]> } {
  for (const k of Object.keys(patch)) if (!isSetting(k)) throw new ConfigError(`config: unknown setting ${k} (radar settings)`);
  const old = loadConfig(h);
  const next = validate({ ...old, ...patch }, "config");
  const changes: Record<string, [unknown, unknown]> = {};
  for (const k of Object.keys(patch) as (keyof Config)[])
    if (JSON.stringify(old[k]) !== JSON.stringify(next[k])) changes[k] = [old[k], next[k]];
  writeFileSync(configPath(h), `${JSON.stringify({ ...next, ...readFile(h)?.unknown }, null, 2)}\n`);
  return { config: next, changes };
}

export function writeDefaultConfig(h: Home): string {
  const p = configPath(h);
  if (!existsSync(p)) writeFileSync(p, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
  return p;
}
