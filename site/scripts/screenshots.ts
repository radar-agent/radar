// Every screenshot of Radar's web UI the docs use, taken again from a fictional demo home in one command:
//
//   pnpm --dir site screenshots [--only home,inbox] [--root <repo>] [--out <dir>] [--build] [--serve]
//
// 1. Fills a new, empty scratch home with scripts/docs/demo-home.ts (the --root repo's copy).
// 2. Serves that repo's built web UI (<root>/ui, from `pnpm build:web`; --build runs it first) with `radar ui` from
//    its src/, against the scratch home only. The UI process sees a fictional machine name and login, fake harness
//    commands (logged in), and a fake Herdr whose Radar tab is idle: nothing from the machine taking the shots, or
//    from a Radar running on it, shows, and the shots come out the same on any machine.
// 3. Drives headless Chromium (playwright-core) through SHOTS at 1440x900, device scale 2, dark unless a shot says
//    otherwise, and writes each as WebP under 250 KB to --out (default: assets/docs/screenshots beside this script).
// 4. Fails a shot whose page shows anything of the real machine: the login, the host name, its network addresses,
//    the home folder's path, the git name, or an email outside example.com.
//
// A shot can name a scene (scripts/docs/demo-scenes.ts): a state only it shows, such as a held workstream, set on the
// demo home just before it and taken off just after. A shot whose own steps change the demo (making a join code) goes
// at the end of SHOTS, so no other sees it.
//
// --serve stops after step 2 and prints the UI's address, for finding what a new shot should frame. To add a shot,
// add an entry to SHOTS; when it needs data the demo lacks, add that to scripts/docs/demo-home.ts (site/AGENTS.md).
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir, hostname, networkInterfaces, tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECKOUT = resolve(HERE, "..", "..");

/** What a shot does before it's taken, in order. */
type Step =
  | { click: string }
  /** Types into a field: [its selector, the text]. */
  | { fill: [string, string] }
  | { hover: string }
  | { press: string }
  | { scroll: string }
  /** Milliseconds to let the page settle (a chart animating, a lazy panel). */
  | { wait: number };

/** Part of the page instead of the window: the box around every element `selectors` names (a Playwright selector
 *  each; of its matches, the smallest), grown by `pad`, then cut to `height` from its top. */
type Crop = { selectors: string[]; pad?: number; height?: number };

type Shot = {
  /** The file: <name>.webp. */
  name: string;
  /** What it shows, for the list `--only` reads and the report. */
  shows: string;
  /** The hash route (`/inbox`), or one built from the demo's tickets (their ids change every run). */
  route: string | ((d: Demo) => string);
  theme?: "dark" | "light";
  /** The window's height in CSS pixels (default 900); the width is always 1440. */
  height?: number;
  /** A selector that must be on the page before anything else happens. */
  waitFor?: string;
  steps?: Step[];
  crop?: Crop;
  /** A scene of scripts/docs/demo-scenes.ts, on for this shot only. */
  scene?: string;
};

/** A card in the UI by the start of its title, as written in the source (CSS may show it in capitals). A crop takes
 *  the smallest element its selector matches, so this is the card itself, never a card around it. */
const card = (title: string) => `[data-slot=card]:has(:text-matches("^${title}"))`;

// The screenshots. Names are what docs/site pages and the landing page use (<Screenshot src="home.webp">): renaming
// one means changing them too.
const SHOTS: Shot[] = [
  { name: "home", shows: "Home: what waits on you, the workstreams, running workers and the Radar panel", route: "/" },
  {
    name: "home-light",
    shows: "Home in the light theme",
    route: "/",
    theme: "light",
  },
  { name: "inbox", shows: "The inbox with a decision open: two options, their costs and Radar's pick", route: "/inbox" },
  {
    name: "stream",
    shows: "The top of a workstream's page: goal, milestone, autonomy, counts, its team and work graph",
    route: "/streams/checkout",
    height: 1100,
    waitFor: ".react-flow__node",
    steps: [{ wait: 1500 }],
    crop: { selectors: ["main"], height: 1070 },
  },
  {
    name: "fleet",
    shows: "A workstream's agents card and its lanes of who did what with whom",
    route: "/streams/checkout",
    steps: [{ scroll: card("Who did what with whom") }, { wait: 800 }],
    crop: { selectors: [card("Agents"), card("Who did what with whom")], pad: 12 },
  },
  {
    name: "worker",
    shows: "A running ticket's page: its worker panel, live output, a message Radar sent it",
    route: (d) => `/ticket/${d.ticket("Wire the checkout_v2 flag")}`,
    waitFor: card("Working now"),
    crop: { selectors: ["main"], height: 670 },
  },
  {
    name: "radar-panel",
    shows: "The Radar panel on Home: this morning's conversation with Radar",
    route: "/",
    waitFor: 'section[aria-label="Talk to Radar"]',
    crop: { selectors: ['section[aria-label="Talk to Radar"]'], pad: 10 },
  },
  { name: "machines", shows: "Machines: this one and a joined Mac mini, with CPU, memory, disk and Docker", route: "/machines" },
  {
    name: "insights",
    shows: "Insights: runs, tokens, cost, cache hits, the 8-week heatmap and tokens by day",
    route: "/insights",
    steps: [{ wait: 1000 }],
  },
  {
    name: "insights-tokens",
    shows: "Insights: token stats (what each request's window held) and what each role starts with",
    route: "/insights",
    height: 1100,
    steps: [{ scroll: card("Token stats") }, { wait: 1000 }],
    crop: { selectors: [card("Token stats"), card("What each role starts with")], pad: 12 },
  },
  {
    name: "insights-run",
    shows: "A ticket's Runs section: the run's context now, its timing, and its context timeline request by request",
    route: (d) => `/ticket/${d.ticket("Saved cards UI")}`,
    height: 1100,
    waitFor: 'section[aria-label="Runs"]',
    steps: [{ scroll: card("Context timeline") }, { wait: 1500 }],
    crop: { selectors: ['section[aria-label="Runs"] h2', card("Context timeline")], pad: 12 },
  },
  {
    name: "models",
    shows: "Models, Who runs what: each role's configurations, best first",
    route: "/models",
    height: 1110,
    steps: [{ click: 'button:text-is("Who runs what")' }, { wait: 600 }],
  },
  { name: "activity", shows: "Activity: the development loop's numbers by role, and the log every process writes", route: "/activity" },
  { name: "prs", shows: "Pull requests: each PR Radar follows, its stage and what it waits on", route: "/prs" },
  {
    name: "prs-feedback",
    shows: "Pull requests on the Feedback tab: a PR with review threads to fix, and the checkboxes for what starts a round",
    route: "/prs",
    steps: [{ click: 'button:has-text("Feedback")' }, { wait: 600 }],
    crop: { selectors: ["main"], height: 420 },
  },
  { name: "memory", shows: "Memory: the notes Radar keeps, by kind", route: "/memory" },
  { name: "services", shows: "Services: Slack and Intercom connected, the others not", route: "/services" },
  { name: "settings", shows: "Settings: how work runs, and what starts a PR round", route: "/settings" },
  {
    name: "graph",
    shows: "The work graph of one workstream: its tickets, chains and epics",
    route: "/graph?scope=stream:checkout",
    waitFor: ".react-flow__node",
    steps: [{ wait: 1500 }],
  },
  {
    name: "flow",
    shows: "The Flow page: each stage, the role it runs for the checkout stream, and where its work goes",
    route: "/flow?stream=checkout",
    waitFor: ".react-flow__node",
    steps: [{ wait: 1500 }],
  },
  {
    name: "flows",
    shows: "The Flow page's workflows: report-to-fix drawn as its nodes and the outcomes between them, with its numbers and runs",
    route: "/flow",
    waitFor: ".react-flow__node",
    steps: [{ wait: 1200 }, { scroll: 'section[aria-label="Workflows"]' }, { wait: 1500 }],
    crop: { selectors: ['section[aria-label="Workflows"]'], pad: 12 },
  },
  {
    name: "flows-compose",
    shows:
      "The workflow ship-feature: a build, then a group running its docs workflow and a phone check at once, then a question for the person",
    route: "/flow",
    waitFor: ".react-flow__node",
    steps: [
      { wait: 1200 },
      { scroll: 'section[aria-label="Workflows"]' },
      { click: 'section[aria-label="Workflows"] button:has-text("ship-feature")' },
      { wait: 1500 },
    ],
    crop: { selectors: ['section[aria-label="Workflows"]'], pad: 12 },
  },
  {
    name: "flows-edit",
    shows:
      "Editing report-to-fix on the canvas: the palette of node types, the graph with each node's handles, and Triage picked in the inspector",
    route: "/flow",
    waitFor: ".react-flow__node",
    steps: [
      { wait: 1200 },
      { scroll: 'section[aria-label="Workflows"]' },
      { click: 'section[aria-label="Workflows"] button:text-is("Edit")' },
      { wait: 2000 },
      { click: '[aria-label="Workflow editor"] .react-flow__node[data-id="triage"]' },
      { wait: 800 },
    ],
    crop: { selectors: ['section[aria-label="Workflows"]'], pad: 12 },
  },
  {
    name: "flow-rules",
    shows: "Editing a stage's rules on the Flow page: PR rounds in the checkout workflow, a rule per failing check",
    route: "/flow?stream=checkout",
    waitFor: ".react-flow__node",
    steps: [
      { wait: 1200 },
      { click: '.react-flow__node:has-text("PR rounds")' },
      { click: 'button:has-text("Edit rules")' },
      { wait: 600 },
      { scroll: 'button:has-text("Save")' },
    ],
    crop: { selectors: ['div.rounded-lg.border.bg-card:has(button:has-text("Save"))'], pad: 12 },
  },
  { name: "board", shows: "The board: tickets in columns by where each stands", route: "/board" },
  { name: "plugins", shows: "Plugins: each plugin as a card, whether it's on and ready here, and what it adds", route: "/plugins" },
  {
    name: "inbox-message",
    shows: "The inbox's Messages tab with a Slack reply selected: the message it answers, the text, send, drop, edit, send back",
    route: "/inbox",
    steps: [{ click: 'button:has-text("Messages")' }, { click: "text=#shop-dev" }, { wait: 600 }],
  },
  {
    name: "models-access",
    shows:
      "Models, What Radar may use: each harness and connection switched on, the never-train switch, and one connection open: what its provider trains on, where to check, its models",
    route: "/models",
    height: 1500,
    steps: [{ click: 'button:text-is("What Radar may use")' }, { click: 'button:has-text("Claude subscription") >> nth=0' }, { wait: 600 }],
    crop: { selectors: ["main"], height: 1275 },
  },
  {
    name: "git-hosts",
    shows: "Git hosts: github.com through the gh login, and a Forgejo server connected with a token, with the repos on each",
    route: "/git-hosts",
    height: 960,
  },
  {
    name: "voices",
    shows: "Voices: the person's own and the company's, with their traits",
    route: "/voices",
    crop: { selectors: ["main"], height: 290 },
  },
  {
    name: "meetings",
    shows: "Meetings: your open commitments and others', each with its due date, and the meetings read so far",
    route: "/meetings",
    crop: { selectors: ["main"], height: 640 },
  },
  {
    name: "rules-proposed",
    shows: "Rules, Waiting for you: a rule Radar learned from repeated edits, with its evidence count, Accept and Retire",
    route: "/rules?status=proposed",
    crop: { selectors: ["main"], height: 290 },
  },
  {
    name: "ticket-history",
    shows: "A ticket's history: filed, claimed, handed back, blocked in review, the round that fixed it, passed, the PR opened and merged",
    route: (d) => `/ticket/${d.ticket("Analytics: send checkout step events")}`,
    height: 1300,
    waitFor: card("History"),
    crop: { selectors: ["main div:has(> h1)", card("History")], pad: 16 },
  },
  {
    name: "review-passed",
    shows: "A ticket's handoff with the review gate's verdict: the two configurations that reviewed, and an advisory finding",
    route: (d) => `/ticket/${d.ticket("Analytics: send checkout step events")}`,
    waitFor: card("Handoff"),
    crop: { selectors: ["main div:has(> h1)", card("Handoff")], pad: 16 },
  },
  // Scenes: a state only these shots show, on just before each and off just after (scripts/docs/demo-scenes.ts).
  {
    name: "home-held",
    shows: "Home with a held workstream's banner: why, by whom, since and until, and Resume",
    route: "/",
    scene: "held-stream",
  },
  {
    name: "models-held",
    shows: "Models with claude/subscription held at its weekly limit (until when, Resume now) and each role's next configuration",
    route: "/models",
    height: 1500,
    scene: "claude-limit",
    steps: [{ click: 'button:text-is("Who runs what")' }, { wait: 600 }],
    crop: { selectors: ["main"], height: 1440 },
  },
  // Last: making a join code adds a machine that hasn't joined yet, which every page after would show.
  {
    name: "machines-join",
    shows: "Machines, Add a worker machine, after Make a join code: the commands to run on the new machine, and Copy",
    route: "/machines",
    steps: [{ fill: ["input[placeholder*=gpu-box]", "gpu-box"] }, { click: 'button:has-text("Make a join code")' }, { wait: 800 }],
    crop: { selectors: ['section.border-dashed:has-text("Add a worker machine")'], pad: 12 },
  },
];

// ------------------------------------------------------------------------------------------------- arguments
const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? "") : undefined;
};
const has = (name: string) => args.includes(`--${name}`);
if (has("help")) {
  console.log(
    "pnpm --dir site screenshots [--only a,b] [--root <repo>] [--out <dir>] [--tz <zone>] [--build] [--serve] [--keep-home] [--list]",
  );
  process.exit(0);
}
if (has("list")) {
  for (const s of SHOTS) console.log(`${s.name.padEnd(16)} ${typeof s.route === "string" ? s.route : "(a ticket)"}  ${s.shows}`);
  process.exit(0);
}
const ROOT = resolve(flag("root") ?? CHECKOUT);
const OUT = resolve(flag("out") ?? join(CHECKOUT, "assets", "docs", "screenshots"));
const TZ = flag("tz") ?? "America/New_York";
const only = flag("only")?.split(",").filter(Boolean);
const unknown = only?.filter((n) => !SHOTS.some((s) => s.name === n)) ?? [];
if (unknown.length) throw new Error(`no shot named ${unknown.join(", ")} (--list shows them)`);
const shots = only ? SHOTS.filter((s) => only.includes(s.name)) : SHOTS;
const MAX_BYTES = 250 * 1024;

if (!existsSync(join(ROOT, "src", "cli", "main.ts"))) throw new Error(`${ROOT} isn't a Radar checkout (no src/cli/main.ts)`);
if (has("build")) execFileSync("pnpm", ["build:web"], { cwd: ROOT, stdio: "inherit" });
if (!existsSync(join(ROOT, "ui", "index.html")))
  throw new Error(`${ROOT}/ui has no built web UI: run pnpm build:web there first, or pass --build`);

// ------------------------------------------------------------------------------------------------- privacy
/** Text that would give away the machine taking the shots or the person running it. */
function denyList(): { what: string; re: RegExp }[] {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = (s: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${esc(s)}($|[^\\p{L}\\p{N}])`, "iu");
  const host = hostname();
  const out = [
    { what: "this machine's login", re: word(userInfo().username) },
    { what: "this machine's host name", re: word(host) },
    { what: "this machine's host name", re: word(host.replace(/\.local$/, "")) },
    { what: "the home folder's path", re: new RegExp(esc(homedir()), "i") },
  ];
  for (const i of Object.values(networkInterfaces()).flat())
    if (i && !i.internal) out.push({ what: "this machine's network address", re: word(i.address) });
  for (const key of ["user.name", "user.email"])
    try {
      const v = execFileSync("git", ["config", "--global", key], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      if (v && (key === "user.email" || v.includes(" "))) out.push({ what: `your git ${key}`, re: word(v) });
    } catch {}
  return out;
}
const DENY = denyList();
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
function leaks(text: string): string[] {
  const found = DENY.filter((d) => d.re.test(text)).map((d) => d.what);
  for (const m of text.match(EMAIL) ?? []) if (!/@example\.com$/i.test(m)) found.push(`an email (${m})`);
  return [...new Set(found)];
}

// ------------------------------------------------------------------------------------------------- the demo home
const home = mkdtempSync(join(tmpdir(), "radar-shots-"));
const demoHome = join(home, "home");
const token = randomBytes(18).toString("hex");
/** The child processes' environment: none of the caller's Radar, Herdr or agent session settings get through. */
const env: Record<string, string> = Object.fromEntries(
  Object.entries(process.env).filter(
    (e): e is [string, string] => typeof e[1] === "string" && !/^(RADAR_|HERDR_|CLAUDE_|CODEX_|PI_)/.test(e[0]),
  ),
);
Object.assign(env, {
  RADAR_HOME: demoHome,
  RADAR_VAULT: "file",
  RADAR_NO_TMUTIL: "1",
  RADAR_NO_GPU_PROBE: "1",
  TZ,
});
console.log(`demo home: ${demoHome}`);
execFileSync(process.execPath, [join(ROOT, "scripts", "docs", "demo-home.ts")], { env, stdio: "inherit" });

// A fake Herdr for the Radar panel (src/lead/chat.ts reads Radar's tab through it): one workspace with a radar tab
// whose agent is idle and whose input box is empty. Its socket answers the API; its binary answers `pane list|read`.
// It never types: the UI only delivers a message the person sent from it, and the shots send none.
const sock = join(home, "herdr.sock");
const herdr: Server = createServer((c) => {
  let buf = "";
  c.setEncoding("utf8");
  c.on("data", (chunk: string) => {
    buf += chunk;
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      let m: { id?: string; method?: string };
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      const result =
        m.method === "workspace.list"
          ? { workspaces: [{ workspace_id: "demo-ws", label: "radar" }] }
          : m.method === "tab.list"
            ? { tabs: [{ tab_id: "demo-tab", label: "radar" }] }
            : null;
      c.write(`${JSON.stringify(result ? { id: m.id, result } : { id: m.id, error: { code: "demo", message: "not in the demo" } })}\n`);
    }
  });
});
await new Promise<void>((r) => herdr.listen(sock, r));

// The UI's PATH: these fakes, then only the system's own folders and node's and git's, so the Models page shows the
// demo's harnesses, logged in, whatever the machine taking the shots has installed (or is logged in to). Each answers
// what discovery asks (src/harness/<name>): its version, its login, its models. They can't run an agent: none starts.
const bin = join(home, "bin");
mkdirSync(bin);
/** A fake command: each `args` prefix prints its text; anything else fails. */
function fake(name: string, answers: Record<string, string>) {
  const cases = Object.entries(answers)
    .map(([args, out]) => `  "${args}"*) cat <<'EOF'\n${out}\nEOF\n    exit 0 ;;`)
    .join("\n");
  writeFileSync(join(bin, name), `#!/bin/sh\ncase "$*" in\n${cases}\nesac\nexit 1\n`);
  chmodSync(join(bin, name), 0o755);
}
fake("herdr", {
  "pane list": '{"result":{"panes":[{"pane_id":"demo-pane","tab_id":"demo-tab","agent_status":"idle"}]}}',
  "pane read": "",
});
fake("claude", { "auth status": '{"loggedIn":true,"authMethod":"claude.ai"}', "--version": "2.3.0 (Claude Code)" });
fake("codex", {
  "login status": "Logged in using ChatGPT",
  "--version": "codex-cli 0.90.0",
  "debug models": JSON.stringify({
    models: [
      {
        slug: "gpt-6.2-sol",
        context_window: 400000,
        supported_reasoning_levels: ["low", "medium", "high", "xhigh"].map((effort) => ({ effort })),
      },
    ],
  }),
  "mcp list": "[]",
});
fake("pi", {
  "--list-models":
    "provider    model                     context  max-out  thinking  images\nopenrouter  deepseek/deepseek-v4-pro  160K     32K      yes       no",
  "--version": "0.72.0",
  "auth check --provider openrouter": '{"status":"ready","authType":"api_key"}',
  "auth check": '{"status":"missing","reason":"no_api_key"}',
});
const which = (cmd: string) => {
  try {
    return dirname(execFileSync("/usr/bin/which", [cmd], { encoding: "utf8" }).trim());
  } catch {
    return null;
  }
};
const uiPath = [bin, dirname(process.execPath), which("git"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
  .filter((d, i, a): d is string => Boolean(d) && a.indexOf(d) === i)
  .join(":");

// The UI, from the root's src/ (never a dist/), seeing a fictional host and login: Machines shows this machine's
// host name, and the person's actor is their login.
const preload = `data:text/javascript,${encodeURIComponent(
  'import os from "node:os"; import { syncBuiltinESMExports } from "node:module";' +
    'const u = os.userInfo; os.hostname = () => "studio.local"; os.userInfo = (o) => ({ ...u(o), username: "alex" });' +
    "const lo = os.networkInterfaces().lo0 ?? os.networkInterfaces().lo ?? [];" +
    'os.networkInterfaces = () => ({ lo0: lo, en0: [{ address: "192.168.1.20", netmask: "255.255.255.0", family: "IPv4", mac: "02:00:00:00:00:01", internal: false, cidr: "192.168.1.20/24" }] });' +
    "syncBuiltinESMExports();",
)}`;
/** Runs a scene of scripts/docs/demo-scenes.ts on the demo home, seeing the same fictional machine as the UI. */
const scene = (name: string, step: "on" | "off") =>
  execFileSync(process.execPath, ["--import", preload, join(ROOT, "scripts", "docs", "demo-scenes.ts"), name, step], {
    env,
    stdio: "inherit",
  });
const port = await new Promise<number>((r) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const p = (s.address() as { port: number }).port;
    s.close(() => r(p));
  });
});
const ui: ChildProcess = spawn(process.execPath, ["--import", preload, join(ROOT, "src", "cli", "main.ts"), "ui", "--port", String(port)], {
  env: {
    ...env,
    RADAR_UI_TOKEN: token,
    PATH: uiPath,
    CLAUDE_CONFIG_DIR: join(demoHome, "claude"),
    PI_CODING_AGENT_DIR: join(home, "pi"),
    CODEX_HOME: join(home, "codex"),
    HERDR_SOCKET_PATH: sock,
    HERDR_BIN_PATH: join(bin, "herdr"),
  },
  stdio: ["ignore", "ignore", "inherit"],
});
const base = `http://127.0.0.1:${port}`;
let browser: Browser | null = null;
const stop = async () => {
  await browser?.close().catch(() => {});
  ui.kill();
  herdr.close();
  if (!has("keep-home") && !has("serve")) rmSync(home, { recursive: true, force: true });
};
process.on("SIGINT", () => void stop().then(() => process.exit(130)));

for (let i = 0; ; i++) {
  const ok = await fetch(`${base}/api/meta`, { headers: { cookie: `radar_ui=${token}` } })
    .then((r) => r.ok)
    .catch(() => false);
  if (ok) break;
  if (i > 100 || ui.exitCode !== null) {
    await stop();
    throw new Error("radar ui didn't come up");
  }
  await new Promise((r) => setTimeout(r, 200));
}

if (has("serve")) {
  console.log(`\nThe demo's UI: ${base}/?token=${token}\nCtrl-C stops it (the demo home stays at ${demoHome}).`);
  await new Promise(() => {});
}

// ------------------------------------------------------------------------------------------------- the shots
type Demo = { ticket: (titleStart: string) => string };
const tickets = (await fetch(`${base}/api/r/ticket?limit=1000`, { headers: { cookie: `radar_ui=${token}` } }).then((r) => r.json())) as {
  id: string;
  title: string;
}[];
const demo: Demo = {
  ticket(start) {
    const t = tickets.find((x) => x.title.startsWith(start));
    if (!t) throw new Error(`the demo has no ticket titled "${start}…"`);
    return t.id;
  },
};

/** The newest Chromium headless shell Playwright has downloaded, when the one this playwright-core wants isn't there. */
function chromiumPath(): string | undefined {
  if (existsSync(chromium.executablePath())) return undefined;
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ??
    (process.platform === "darwin" ? join(homedir(), "Library", "Caches", "ms-playwright") : join(homedir(), ".cache", "ms-playwright"));
  const dirs = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium_headless_shell-\d+$/.test(d)) : [];
  for (const d of dirs.sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))) {
    for (const sub of ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64", "chrome-headless-shell-linux64"]) {
      const p = join(cache, d, sub, "chrome-headless-shell");
      if (existsSync(p)) return p;
    }
  }
  throw new Error("no Chromium for Playwright: run pnpm --dir site exec playwright-core install chromium-headless-shell");
}

browser = await chromium.launch({ executablePath: chromiumPath() });
const contexts = new Map<string, BrowserContext>();
async function pageFor(theme: "dark" | "light"): Promise<Page> {
  let ctx = contexts.get(theme);
  if (!ctx) {
    ctx = await (browser as Browser).newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: theme,
      reducedMotion: "reduce",
      timezoneId: TZ,
      locale: "en-US",
    });
    await ctx.addCookies([{ name: "radar_ui", value: token, url: base }]);
    contexts.set(theme, ctx);
    await ctx.newPage();
  }
  return ctx.pages()[0] as Page;
}

/** PNG to WebP in the browser's own encoder, lowering the quality until it fits under MAX_BYTES. */
async function toWebp(png: Buffer): Promise<Buffer> {
  const enc = await (browser as Browser).newPage();
  try {
    for (let q = 0.92; q >= 0.4; q -= 0.06) {
      const b64 = await enc.evaluate(
        async ([src, quality]) => {
          const img = new Image();
          img.src = src as string;
          await img.decode();
          const canvas = document.createElement("canvas");
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.getContext("2d")?.drawImage(img, 0, 0);
          return canvas.toDataURL("image/webp", quality as number).split(",")[1] ?? "";
        },
        [`data:image/png;base64,${png.toString("base64")}`, q] as const,
      );
      const out = Buffer.from(b64, "base64");
      if (out.length <= MAX_BYTES) return out;
    }
    throw new Error("can't get it under 250 KB: crop it smaller");
  } finally {
    await enc.close();
  }
}

async function take(s: Shot): Promise<{ bytes: number; w: number; h: number }> {
  const page = await pageFor(s.theme ?? "dark");
  await page.setViewportSize({ width: 1440, height: s.height ?? 900 });
  const route = typeof s.route === "string" ? s.route : s.route(demo);
  await page.goto("about:blank");
  await page.goto(`${base}/#${route}`);
  await page.waitForSelector("main h1, main h2", { timeout: 15_000 });
  if (s.waitFor) await page.locator(s.waitFor).first().waitFor({ timeout: 15_000 });
  await page.evaluate(() => document.fonts.ready);
  // Loaded: no skeleton left, and the page's live connection up (the sidebar says Live, not Offline).
  await page.waitForFunction(
    () => !document.querySelector(".animate-pulse.bg-muted") && !document.querySelector("aside")?.textContent?.endsWith("Offline"),
    null,
    { timeout: 20_000 },
  );
  await page.waitForTimeout(1200);
  for (const st of s.steps ?? []) {
    if ("click" in st) await page.locator(st.click).first().click();
    else if ("fill" in st) await page.locator(st.fill[0]).first().fill(st.fill[1]);
    else if ("hover" in st) await page.locator(st.hover).first().hover();
    else if ("press" in st) await page.keyboard.press(st.press);
    else if ("scroll" in st) await page.locator(st.scroll).first().scrollIntoViewIfNeeded();
    else await page.waitForTimeout(st.wait);
  }
  // A crop is of the page itself: the floating "Talk to Radar" button stays out of it.
  if (s.crop) await page.addStyleTag({ content: 'button.fixed[aria-label="Talk to Radar"] { display: none !important; }' });
  // Every text node, hidden ones too, and the tooltips, one per line so no two words run together.
  const text = await page.evaluate(() => {
    const out: string[] = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) out.push(walk.currentNode.nodeValue ?? "");
    for (const el of document.querySelectorAll("[title], [alt], [aria-label]"))
      out.push(...["title", "alt", "aria-label"].map((a) => el.getAttribute(a) ?? ""));
    return out.join("\n");
  });
  const found = leaks(text);
  if (found.length) throw new Error(`the page shows ${found.join(", ")}`);
  let png: Buffer;
  if (!s.crop) png = await page.screenshot({ animations: "disabled", caret: "hide" });
  else {
    const boxes = [];
    for (const sel of s.crop.selectors) {
      await page.locator(sel).first().waitFor({ timeout: 15_000 });
      const all = await page.locator(sel).evaluateAll((ns) =>
        ns.map((n) => {
          const r = n.getBoundingClientRect();
          return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height };
        }),
      );
      const shown = all.filter((b) => b.w > 0 && b.h > 0).sort((a, b) => a.w * a.h - b.w * b.h);
      if (!shown[0]) throw new Error(`nothing shown for ${sel}`);
      boxes.push(shown[0]);
    }
    const pad = s.crop.pad ?? 0;
    const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
    const y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
    const right = Math.min(1440, Math.max(...boxes.map((b) => b.x + b.w)) + pad);
    let h = Math.max(...boxes.map((b) => b.y + b.h)) + pad - y;
    if (s.crop.height) h = Math.min(h, s.crop.height);
    png = await page.screenshot({
      animations: "disabled",
      caret: "hide",
      fullPage: true,
      clip: { x, y, width: right - x, height: h },
    });
  }
  const webp = await toWebp(png);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${s.name}.webp`), webp);
  const size = png.readUInt32BE(16);
  return { bytes: webp.length, w: size, h: png.readUInt32BE(20) };
}

const failed: string[] = [];
try {
  for (const s of shots) {
    try {
      if (s.scene) scene(s.scene, "on");
      const r = await take(s);
      console.log(`${s.name.padEnd(16)} ${r.w}x${r.h}  ${Math.round(r.bytes / 1024)} KB`);
    } catch (e) {
      failed.push(s.name);
      console.error(`${s.name.padEnd(16)} FAILED: ${(e as Error).message.split("\n")[0]}`);
    } finally {
      if (s.scene) scene(s.scene, "off");
    }
  }
} finally {
  await stop();
}
console.log(failed.length ? `\n${failed.length} failed: ${failed.join(", ")}` : `\nwrote ${shots.length} to ${OUT}`);
process.exit(failed.length ? 1 : 0);
