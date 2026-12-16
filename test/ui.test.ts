// biome-ignore-all lint/suspicious/noExplicitAny: JSON from the API under test
import assert from "node:assert/strict";
import { request } from "node:http";
import { afterEach, beforeEach, test } from "node:test";
import * as jobRuns from "../src/data/tables/job-runs.ts";
import { upsertAdopted, upsertRead } from "../src/data/tables/prs.ts";
import { ADAPTERS } from "../src/harness/registry.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { type Ctx, perform, RESOURCES } from "../src/resources/registry.ts";
import { createStream } from "../src/tasks/streams.ts";
import { createTicket, relate } from "../src/tasks/tickets.ts";
import { startUi } from "../src/ui/server.ts";
import { type World, world } from "./helpers.ts";

let w: World;
let ui: { url: string; close: () => void };
let base: string;
let cookie: string;
beforeEach(async () => {
  w = world();
  const c: Ctx = { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: "human:me" };
  ui = await startUi(c, { port: 0, style: "radar", token: "t0ken-for-tests-0123456789abcdef" });
  base = new URL(ui.url).origin;
  const r = await fetch(ui.url, { redirect: "manual" });
  cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] as string;
});
afterEach(() => {
  ui.close();
  w.cleanup();
});

const call = (path: string, init: RequestInit = {}) =>
  fetch(base + path, { ...init, headers: { cookie, "content-type": "application/json", ...(init.headers ?? {}) } });

/** A raw request, so the Host header can be anything. */
function raw(path: string, headers: Record<string, string>): Promise<number> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = request({ host: u.hostname, port: u.port, path, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

test("nothing is reachable without the token; the token becomes an HttpOnly cookie", async () => {
  assert.equal((await fetch(`${base}/api/board`)).status, 401);
  assert.equal((await fetch(`${base}/?token=wrong`, { redirect: "manual" })).status, 401);
  const r = await fetch(ui.url, { redirect: "manual" });
  assert.equal(r.status, 303);
  assert.match(r.headers.get("set-cookie") ?? "", /HttpOnly; SameSite=Strict/);
  assert.equal((await call("/api/board")).status, 200);
});

test("other hostnames are refused (DNS rebinding), and so are cross-site writes", async () => {
  assert.equal(await raw("/api/board", { host: "evil.example:80", cookie }), 421);
  const cross = await call("/api/r/ticket", {
    method: "POST",
    body: JSON.stringify({ title: "x" }),
    headers: { origin: "https://evil.example" },
  });
  assert.equal(cross.status, 403);
});

test("records: create, read, patch and delete through the API, with the same rules as the CLI", async () => {
  const created: any = await (
    await call("/api/r/ticket", { method: "POST", body: JSON.stringify({ title: "From the UI", brief: "**bold** <script>x</script>" }) })
  ).json();
  assert.match(created.id, /^rd-/);
  const got: any = await (await call(`/api/r/ticket/${created.id}`)).json();
  assert.match(got._html.brief, /<strong>bold<\/strong>/);
  assert.doesNotMatch(got._html.brief, /<script>/, "markdown from the database is escaped");
  const bad = await call(`/api/r/ticket/${created.id}`, { method: "PATCH", body: JSON.stringify({ status: "in_progress" }) });
  assert.equal(bad.status, 400, "the status machine holds here too");
  const ok: any = await (await call(`/api/r/ticket/${created.id}`, { method: "PATCH", body: JSON.stringify({ priority: "1" }) })).json();
  assert.equal(ok.priority, 1);
  const ev = w.db.prepare("SELECT actor FROM events WHERE ticket = ? AND kind = 'updated'").get(created.id) as { actor: string };
  assert.equal(ev.actor, "human:me via ui");
  assert.equal((await call(`/api/r/ticket/${created.id}`, { method: "DELETE" })).status, 200);
});

test("the board, inbox, schema, style and page all serve", async () => {
  for (const p of ["/api/board", "/api/inbox", "/api/schema", "/api/graph", "/api/pool", "/api/usage", "/api/logs", "/api/digest"])
    assert.equal((await call(p)).status, 200, p);
  const css = await (await call("/style.css")).text();
  assert.match(css, /--color-accent/);
  const page = await (await call("/")).text();
  assert.match(page, /<title>Radar<\/title>/);
  assert.equal((await call("/../../etc/passwd")).status, 200, "unknown paths fall back to the page, never the filesystem");
  assert.doesNotMatch(await (await call("/../../etc/passwd")).text(), /root:/);
});

test("insights serve the same shape for any scope, and a bad scope is a 400 that says the grammar", async () => {
  assert.equal((await fetch(`${base}/api/insights`)).status, 401, "behind the token like every other read");
  for (const p of [
    "/api/insights",
    "/api/insights?since=30d&scope=stream:general,role:coder",
    "/api/insights?since=all&scope=run:rd-none%231",
    "/api/insights?scope=day:2026-12-01",
  ]) {
    const r = await call(p);
    assert.equal(r.status, 200, p);
    const d: any = await r.json();
    // Every key the pages read.
    for (const k of ["config", "machine", "program", "repo", "role", "rules", "section", "slowest", "stream", "tool"])
      assert.ok(k in d.rankings, `${p}: rankings.${k}`);
    for (const k of ["scope", "range", "totals", "composition", "timing", "byDay", "heatmap", "waste", "runs", "run", "gaps"])
      assert.ok(k in d, `${p}: ${k}`);
    assert.deepEqual(Object.keys(d.rankings).sort(), [
      "config",
      "machine",
      "program",
      "repo",
      "role",
      "rules",
      "section",
      "skill",
      "skillsSection",
      "slowest",
      "stream",
      "tool",
    ]);
    assert.deepEqual(
      d.categories.slices.map((s: { key: string }) => s.key),
      ["system", "schemas", "injected", "skills", "user", "tools", "reasoning", "answers"],
    );
    assert.deepEqual(
      d.time.slices.map((s: { key: string }) => s.key),
      ["ttft", "reasoning", "answers", "toolArgs", "toolRuns", "overhead"],
    );
    assert.deepEqual(d.roles, []);
    assert.equal(d.totals.tokens, 0);
    assert.equal(d.totals.costUsd, 0);
    assert.equal(d.heatmap.length, 56, "eight weeks, empty or not");
    assert.ok(d.heatmap.every((h: { runs: number }) => h.runs === 0));
  }
  const runs = await call("/api/insights/runs?since=30d&scope=role:lead&limit=3");
  assert.equal(runs.status, 200);
  assert.deepEqual(await runs.json(), [], "the costliest runs in a scope: none yet");
  assert.equal((await call("/api/insights/runs?scope=colour:blue")).status, 400, "the same scope grammar");
  for (const [p, said] of [
    ["/api/insights?scope=colour:blue", /keys: stream, repo/],
    ["/api/insights?scope=run:rd-x", /run:<ticket>#<epoch>/],
    ["/api/insights?since=forever", /since is one of/],
  ] as const) {
    const r = await call(p);
    assert.equal(r.status, 400, p);
    assert.match(await r.text(), said);
  }
});

test("the work graph, the streams and a stream's page serve; the board filters by stream; an unknown scope is a 404", async () => {
  const epic = createTicket(w.db, "human:me", { title: "Loans", type: "epic" });
  createStream(w.db, "t", 6, "cult", { match: { epics: [epic.id] } });
  const inside = createTicket(w.db, "human:me", { title: "Batch board" });
  relate(w.db, "human:me", epic.id, inside.id, "parent_of");
  const outside = createTicket(w.db, "human:me", { title: "Unrelated" });
  const g: any = await (await call("/api/graph?scope=stream:cult")).json();
  assert.deepEqual(g.nodes.map((n: any) => n.id).sort(), [epic.id, inside.id].sort());
  const all: any = await (await call("/api/graph")).json();
  assert.ok(all.nodes.some((n: any) => n.id === outside.id));
  const streams: any = await (await call("/api/streams")).json();
  assert.deepEqual(
    streams.map((s: any) => s.name),
    ["cult", "general"],
  );
  const page: any = await (await call("/api/streams/cult")).json();
  assert.equal(page.counts.tickets, 2);
  const board: any = await (await call("/api/board?stream=general")).json();
  assert.deepEqual(
    board.ready.map((t: any) => t.id),
    [outside.id],
  );
  assert.equal((await call("/api/streams/nope")).status, 404);
  assert.equal((await call("/api/graph?scope=team:x")).status, 404);
});

test("live updates: a change in the database is announced on the stream", async () => {
  const ac = new AbortController();
  const res = await call("/api/stream", { signal: ac.signal });
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const dec = new TextDecoder();
  let text = dec.decode((await reader.read()).value);
  assert.match(text, /event: hello/);
  await call("/api/r/ticket", { method: "POST", body: JSON.stringify({ title: "ping" }) });
  const deadline = Date.now() + 4000;
  while (!/event: change/.test(text) && Date.now() < deadline) text += dec.decode((await reader.read()).value);
  ac.abort();
  assert.match(text, /event: change/);
});

test("a restarted UI keeps its token, so a page already open keeps working; the token file is the owner's only", async () => {
  const c: Ctx = { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: "human:me" };
  const saved = process.env.RADAR_UI_TOKEN;
  delete process.env.RADAR_UI_TOKEN;
  try {
    const first = await startUi(c, { port: 0, style: "radar" });
    const t1 = new URL(first.url).searchParams.get("token");
    first.close();
    const second = await startUi(c, { port: 0, style: "radar" });
    const t2 = new URL(second.url).searchParams.get("token");
    const r = await fetch(`${new URL(second.url).origin}/api/services`, { headers: { cookie: `radar_ui=${t1}` } });
    second.close();
    assert.equal(t1, t2);
    assert.equal(r.status, 200, "the old tab's cookie still works");
    const { statSync } = await import("node:fs");
    assert.equal(statSync(`${w.home.root}/ui-token`).mode & 0o777, 0o600);
  } finally {
    if (saved !== undefined) process.env.RADAR_UI_TOKEN = saved;
  }
});

test("the Models page's API: who runs what, routes saved through config, servers and keys checked before anything is written", async () => {
  const { mkdtempSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const piDir = mkdtempSync(`${tmpdir()}/radar-pi-ui-`);
  const saved = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = piDir; // never the person's own pi settings
  try {
    const v = (await (await call("/api/models")).json()) as any;
    assert.equal(v.legacy.active, true, "no routes yet: the harness setting decides");
    assert.deepEqual(
      v.tree.map((h: any) => h.name),
      ["claude", "pi", "codex", "grok"],
      "the four layers, harness first: every adapter in the registry",
    );
    for (const h of v.tree)
      assert.ok(h.label && h.supports && ["hard", "advisory", "none"].includes(h.supports.veto), `${h.name} declares what it supports`);
    for (const h of v.tree.filter((x: any) => x.installed))
      for (const cn of h.connections) assert.ok(Array.isArray(cn.models) && typeof cn.listed === "number");
    assert.ok(v.groups.some((g: any) => g.name === "Building" && g.roles.some((r: any) => r.name === "coder")));
    const ok = await call("/api/r/config/config", {
      method: "PATCH",
      body: JSON.stringify({ routes: { "*": ["claude:opus"], coder: ["claude:opus", "pi:openrouter/deepseek/deepseek-v4.1-flash"] } }),
    });
    assert.equal(ok.status, 200);
    const after = (await (await call("/api/models")).json()) as any;
    const coder = after.groups.flatMap((g: any) => g.roles).find((r: any) => r.name === "coder");
    assert.deepEqual(
      [coder.own, coder.routes.map((r: any) => r.route)],
      [true, ["claude/subscription/opus", "pi/openrouter/deepseek/deepseek-v4.1-flash"]],
      "older forms read as configurations",
    );
    assert.equal(coder.routes[1].state === "ok", false, "an OpenRouter model nobody picked doesn't run");
    const sw = await call("/api/models/catalog", {
      method: "POST",
      body: JSON.stringify({
        ops: [
          { op: "switch", target: "claude/subscription/opus", on: false, effort: "max" },
          { op: "budgets", connection: "pi/openrouter", budgets: [{ window: "month", usd: 50, action: "warn" }] },
        ],
      }),
    });
    assert.equal(sw.status, 200);
    const cfgNow = (await (await call("/api/r/config/config")).json()) as any;
    assert.deepEqual(cfgNow.catalog.models["claude/subscription/opus"], { efforts: { max: false } });
    assert.equal(cfgNow.catalog.connections["pi/openrouter"].budgets[0].usd, 50);
    assert.equal(
      (
        await call("/api/models/catalog", {
          method: "POST",
          body: JSON.stringify({ ops: [{ op: "switch", target: "nonsense", on: false }] }),
        })
      ).status,
      400,
    );
    assert.equal(
      (await call("/api/r/config/config", { method: "PATCH", body: JSON.stringify({ routes: { coder: ["gpt-4"] } }) })).status,
      400,
      "a bad route is refused",
    );
    const probe = (await (
      await call("/api/models/servers/probe", { method: "POST", body: JSON.stringify({ baseUrl: "http://127.0.0.1:9/v1" }) })
    ).json()) as any;
    assert.equal(probe.ok, false);
    assert.match(probe.why, /couldn't reach/);
    assert.equal(
      (
        await call("/api/models/servers", {
          method: "POST",
          body: JSON.stringify({ id: "Bad Id", name: "x", baseUrl: "http://x/v1", models: [{ id: "m", context: 32768 }] }),
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call("/api/models/servers", {
          method: "POST",
          body: JSON.stringify({
            id: "box",
            name: "GPU box",
            baseUrl: "http://127.0.0.1:11434/v1",
            models: [{ id: "qwen3-coder:30b", context: 65536 }],
          }),
        })
      ).status,
      200,
    );
    assert.ok(existsSync(`${piDir}/models.json`), "written to pi's settings (here, a temp dir)");
    assert.equal(
      (await call("/api/models/key", { method: "POST", body: JSON.stringify({ provider: "acme", key: "k" }) })).status,
      400,
      "only pi's own providers",
    );
  } finally {
    if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved;
    rmSync(piDir, { recursive: true, force: true });
  }
});

test("the Machines page adds a worker machine (its join command) and removes one", async () => {
  const add = await call("/api/machines", { method: "POST", body: JSON.stringify({ name: "gpu-box" }) });
  assert.equal(add.status, 200);
  const j = (await add.json()) as any;
  assert.match(j.command, /^radar node join radar1\./);
  assert.ok(j.expires > Date.now());
  const list = (await (await call("/api/machines")).json()) as any;
  const box = list.machines.find((m: any) => m.name === "gpu-box");
  assert.equal(box.online, false);
  assert.deepEqual(box.unhealthy, []);
  assert.ok(list.version);
  const here = list.machines.find((m: any) => m.kind === "local");
  assert.deepEqual(
    here.models.harnesses.map((h: any) => h.name),
    ADAPTERS.map((a) => a.name),
    "every harness, Codex and Grok Build included, installed or not",
  );
  for (const h of here.models.harnesses) assert.equal(typeof h.ready, "boolean");
  const bad = await call("/api/machines", { method: "POST", body: JSON.stringify({ name: "Not OK!" }) });
  assert.equal(bad.status, 400, "a name Radar can't use is the person's to fix, not a server error");
  assert.match(((await bad.json()) as any).error, /short, lowercase/);
  assert.equal((await call("/api/machines/gpu-box", { method: "DELETE" })).status, 200);
  assert.equal(((await (await call("/api/machines")).json()) as any).machines.find((m: any) => m.name === "gpu-box").enabled, false);
});

test("the Git hosts page lists hosts and refuses one Radar can't use, saving nothing", async () => {
  const empty = (await (await call("/api/forges")).json()) as any;
  assert.deepEqual(empty.forges, []);
  assert.equal(empty.hookPort, 7422);
  const bad = await call("/api/forges", { method: "POST", body: JSON.stringify({ host: "git.home.lan", kind: "bitbucket", token: "x" }) });
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as any).error, /kind is one of/);
  // A Forgejo that isn't there: the connection test fails, and neither the host nor the token is kept.
  const unreachable = await call("/api/forges", {
    method: "POST",
    body: JSON.stringify({ host: "127.0.0.1:9", kind: "forgejo", url: "http://127.0.0.1:9", token: "t0ken" }),
  });
  assert.equal(unreachable.status, 400);
  assert.match(((await unreachable.json()) as any).error, /couldn't connect to 127\.0\.0\.1:9.*nothing saved/);
  assert.deepEqual(((await (await call("/api/forges")).json()) as any).forges, []);
  const { listSecrets } = await import("../src/secrets/vault.ts");
  assert.deepEqual(
    listSecrets(w.db).map((s) => s.name),
    [],
    "a token that didn't work isn't kept",
  );
  assert.equal((await call("/api/forges/127.0.0.1%3A9", { method: "DELETE" })).status, 400, "removing one that isn't there says so");
});

test("the theme follows the uiStyle setting as it changes, no restart; Settings offers the installed styles", async () => {
  const { mkdirSync, readFileSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { APP_DEFAULTS } = await import("../src/lib/home.ts");
  // A style of your own: radar's, with another accent.
  const mine = JSON.parse(readFileSync(join(APP_DEFAULTS, "styles", "radar.tokens.json"), "utf8"));
  mine.color.accent = { $type: "color", $value: "#123456" };
  mkdirSync(join(w.home.root, "styles"), { recursive: true });
  writeFileSync(join(w.home.root, "styles", "mine.tokens.json"), JSON.stringify(mine));
  const c: Ctx = { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: "human:me" };
  const live = await startUi(c, { port: 0, token: "t0ken-for-tests-0123456789abcdef" }); // no --style: it follows the setting
  try {
    const at = (p: string, init: RequestInit = {}) =>
      fetch(new URL(live.url).origin + p, { ...init, headers: { cookie, "content-type": "application/json" } });
    const setting = ((await (await at("/api/settings")).json()) as any).settings.find((s: any) => s.key === "uiStyle");
    assert.equal(setting.kind, "choice");
    assert.deepEqual(setting.choices.map((x: any) => x.value).sort(), ["mine", "radar"]);
    assert.doesNotMatch(await (await at("/theme.css")).text(), /#123456/);
    assert.equal((await at("/api/r/config/config", { method: "PATCH", body: JSON.stringify({ uiStyle: "mine" }) })).status, 200);
    assert.match(await (await at("/theme.css")).text(), /--primary: #123456/, "the next load wears it");
    // A style that's gone falls back to radar's own, never an unstyled page.
    writeFileSync(join(w.home.root, "styles", "mine.tokens.json"), "not json");
    const css = await at("/theme.css");
    assert.equal(css.status, 200);
    assert.match(await css.text(), /--primary:/);
  } finally {
    live.close();
  }
});

test("holds show everywhere with who, since, until and scope, General's too; the person resumes one from the page", async () => {
  const { holdStream } = await import("../src/tasks/autonomy.ts");
  createStream(w.db, "human:me", 6, "invariant", { title: "Invariant eQMS", match: { titles: ["^eQMS"] } });
  createTicket(w.db, "human:me", { title: "eQMS: audit trail export for the quarterly review, with every signature" });
  const hc = { db: w.db, home: w.home, cfg: w.cfg };
  const why = "the person: nothing new on eQMS until the validation run signs off, then the next wave in order";
  holdStream(hc, "agent:lead", "invariant", { why, until: Date.now() + 86_400_000 });
  holdStream(hc, "human:me", "general", { why: "only eQMS for now", all: true });

  const streams = (await (await call("/api/streams")).json()) as any[];
  const inv = streams.find((s) => s.name === "invariant");
  assert.equal(inv.held.why, why);
  assert.equal(inv.held.by, "agent:lead");
  assert.equal(inv.held.all, false, "new work only by default");
  assert.ok(inv.held.until > Date.now());
  const gen = streams.find((s) => s.name === "general");
  assert.deepEqual([gen.held.all, gen.held.by, gen.held.until], [true, "human:me", null], "General's hold: everything, until resumed");

  const page: any = await (await call("/api/streams/invariant")).json();
  assert.equal(page.drive.held.why, why);
  const home: any = await (await call("/api/home")).json();
  assert.deepEqual(
    home.streams.filter((s: any) => s.held).map((s: any) => s.name),
    ["invariant", "general"],
    "Home shows General's hold though General has no open work",
  );

  const res = await call("/api/streams/resume", { method: "POST", body: JSON.stringify({ name: "invariant" }) });
  assert.equal(res.status, 200);
  const after = (await (await call("/api/streams")).json()) as any[];
  assert.equal(after.find((s) => s.name === "invariant").held, null);
  assert.equal((await call("/api/streams/resume", { method: "POST", body: JSON.stringify({ name: "invariant" }) })).status, 400);
});

test("the PRs page's list has each PR's number, its link and its repo's home page, on any git host", async () => {
  const pr = (owner: string, name: string, number: number, url: string) =>
    upsertRead(w.db, {
      key: `${owner}/${name}#${number}`,
      owner,
      name,
      number,
      url,
      kind: "ours",
      repo: null,
      node_id: null,
      title: `PR ${number}`,
      head_ref: "b",
      head_sha: "s",
      base_ref: "main",
      state: "OPEN",
      adopted_by: null,
      created_at: 1,
      updated_at: 1,
      shepherd: 1,
    });
  pr("acme", "app", 12, "https://github.com/acme/app/pull/12");
  pr("Acme", "Web", 3, "http://git.home.lan:3000/git/acme/web/pulls/3");
  pr("group/sub", "api", 7, "https://gitlab.example.com/group/sub/api/-/merge_requests/7");
  pr("acme", "old-name", 4, "https://github.com/acme/new-name/pull/4");
  upsertAdopted(w.db, {
    key: "acme/app#13",
    owner: "acme",
    name: "app",
    number: 13,
    repo: null,
    adopted_by: null,
    created_at: 1,
    updated_at: 1,
  });

  const rows = (await (await call("/api/r/prs")).json()) as any[];
  const of = (id: string) => rows.find((r) => r.id === id);
  assert.equal(of("acme/app#12").number, 12);
  assert.equal(of("acme/app#12").url, "https://github.com/acme/app/pull/12");
  assert.equal(of("acme/app#12").repo_url, "https://github.com/acme/app");
  assert.equal(of("Acme/Web#3").repo_url, "http://git.home.lan:3000/git/acme/web");
  assert.equal(of("group/sub/api#7").repo_url, "https://gitlab.example.com/group/sub/api");
  assert.equal(of("acme/old-name#4").repo_url, null, "a URL that doesn't name the repo gives no link");
  assert.equal(of("acme/app#13").repo_url, null, "not read yet");
  for (const k of [
    "repo",
    "shepherd_on",
    "hold",
    "to_fix",
    "unworked",
    "draft",
    "author",
    "read_at",
    "review_requested",
    "can_merge",
    "optional_failing",
  ])
    assert.ok(k in of("acme/app#12"), `the page reads ${k}`);
});

test("a list has every field a page reads, without the heavy ones; table=1 is only the table's columns", async () => {
  const c: Ctx = { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: "human:me" };
  const list = async (path: string) => ((await (await call(`/api/r/${path}`)).json()) as any[])[0];
  perform(c, "voice", "create", { input: { name: "plain", description: "Plain", card: { traits: ["dry"] }, examples: ["One."] } });
  perform(c, "rule", "create", { input: { statement: "Say what it does", domain: "docs", scope: "global", source: "explicit_ruling" } });
  perform(c, "source", "create", { input: { kind: "meeting", title: "Weekly", text: "Sam: I'll send it.", meta: { date: "2026-12-01" } } });
  perform(c, "commitment", "create", { input: { text: "Send it", owner: "Sam", mine: true, quote: "I'll send it." } });
  perform(c, "note", "create", { input: { kind: "topic", title: "Topic", body: "A long body" } });
  perform(c, "belief", "create", { input: { note: "topic", claim: "It works", basis: "observed", evidence: ["ticket:rd-000001"] } });
  const t = createTicket(w.db, "human:me", { title: "T", brief: "A long brief" });

  assert.deepEqual((await list("voice")).card.traits, ["dry"]);
  assert.ok(Array.isArray((await list("rule")).evidence));
  assert.equal(typeof (await list("rule")).source, "string");
  assert.equal((await list("sources?kind=meeting")).meta.date, "2026-12-01");
  assert.equal((await list("commitments")).mine, true);
  assert.equal((await list("commitments")).quote, "I'll send it.");
  assert.deepEqual((await list("belief?note=topic")).evidence, ["ticket:rd-000001"]);
  assert.ok("payload" in (await list(`event?ticket=${t.id}`)));

  assert.equal("body" in (await list("note")), false);
  const ticket = await list("tickets");
  assert.equal("attempts" in ticket, true);
  for (const k of ["brief", "handoff", "context"]) assert.equal(k in ticket, false, `a list leaves out ${k}`);
  const row = await list("tickets?table=1");
  assert.deepEqual(Object.keys(row).sort(), ["id", "priority", "repo", "status", "title"]);

  for (const r of RESOURCES)
    for (const k of r.heavy ?? []) {
      assert.ok(r.fields[k], `${r.name} has no field ${k}`);
      assert.ok(!r.columns.includes(k), `${r.name}'s table shows ${k}, so a list can't leave it out`);
    }
});

test("the PRs page knows when the git hosts were last read, and why the latest try failed", async () => {
  const read = async () => (await (await call("/api/prs/read")).json()) as any;
  assert.deepEqual([(await read()).at, (await read()).failed], [null, null]);
  jobRuns.insert(w.db, { job: "pr-poll", at: 1000, status: "ok", note: null });
  jobRuns.insert(w.db, { job: "pr-poll", at: 2000, status: "error", note: "rate limit used up" });
  assert.deepEqual([(await read()).at, (await read()).failed], [1000, { at: 2000, why: "rate limit used up" }]);
  jobRuns.insert(w.db, { job: "pr-poll", at: 3000, status: "ok", note: null });
  assert.deepEqual([(await read()).at, (await read()).failed], [3000, null]);
});
