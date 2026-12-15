// The Plugins page's API (src/plugins/web.ts) through the real server: the list with each plugin's listing and state,
// switching one off and on, its pictures, and its own pages, served only by a signed link and sandboxed.
// biome-ignore-all lint/suspicious/noExplicitAny: JSON from the API under test
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { consoleLogger } from "../src/lib/log.ts";
import { dataDir, pluginsDir, setBuiltInDir } from "../src/plugins/plugins.ts";
import type { Ctx } from "../src/resources/registry.ts";
import { startUi } from "../src/ui/server.ts";
import { type World, world } from "./helpers.ts";

let w: World;
let c: Ctx;
beforeEach(() => {
  w = world();
  setBuiltInDir(join(w.dir, "no-built-in-plugins"));
  c = { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: "human:me" };
  const root = join(pluginsDir(w.home), "queue-chart");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      name: "queue-chart",
      description: "Open pull requests, week by week.",
      metadata: {
        radar: {
          displayName: "Queue Chart",
          category: "dashboards",
          // biome-ignore lint/suspicious/noTemplateCurlyInString: ${CLAUDE_PLUGIN_DATA} is the manifest's own variable, as written
          pages: [{ name: "chart", title: "The queue", file: "${CLAUDE_PLUGIN_DATA}/site/index.html", refresh: "build" }],
        },
      },
    }),
  );
  mkdirSync(join(root, "skills", "build"), { recursive: true });
  writeFileSync(join(root, "skills", "build", "SKILL.md"), "---\nname: build\ndescription: Builds the chart.\n---\nRun it.\n");
  writeFileSync(join(root, "icon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
});
afterEach(() => {
  setBuiltInDir(null);
  w.cleanup();
});

async function ui(f: (base: string, cookie: string) => Promise<void>) {
  const u = await startUi(c, { port: 0, style: "radar", token: "t0ken-for-tests-0123456789abcdef" });
  try {
    const cookie = ((await fetch(u.url, { redirect: "manual" })).headers.get("set-cookie") ?? "").split(";")[0] as string;
    await f(new URL(u.url).origin, cookie);
  } finally {
    u.close();
  }
}

test("the list shows each plugin's listing and state; off and on are the person's, from the page", async () => {
  await ui(async (base, cookie) => {
    assert.equal((await fetch(`${base}/api/plugins`)).status, 401);
    const list: any = await (await fetch(`${base}/api/plugins`, { headers: { cookie } })).json();
    const p = list.plugins[0];
    assert.equal(p.displayName, "Queue Chart");
    assert.equal(p.category, "dashboards");
    assert.equal(p.enabled, true);
    assert.equal(p.icon, "/api/plugins/queue-chart/file/icon.svg");
    assert.match(p.pages[0].problem, /not built yet \(radar plugin refresh queue-chart chart\)/);

    const icon = await fetch(`${base}${p.icon}`, { headers: { cookie } });
    assert.equal(icon.headers.get("content-type"), "image/svg+xml");
    assert.match(icon.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.equal((await fetch(`${base}/api/plugins/queue-chart/file/.claude-plugin/plugin.json`, { headers: { cookie } })).status, 404);

    const off: any = await (
      await fetch(`${base}/api/plugins/queue-chart/off`, { method: "POST", headers: { cookie, origin: base } })
    ).json();
    assert.equal(off.enabled, false);
    const on: any = await (await fetch(`${base}/api/plugins/queue-chart/on`, { method: "POST", headers: { cookie, origin: base } })).json();
    assert.equal(on.enabled, true);
  });
});

test("a plugin's page is served by its signed link alone, sandboxed, and nothing outside its folder", async () => {
  const site = join(dataDir(w.home, "queue-chart"), "site");
  mkdirSync(join(site, "accounts"), { recursive: true });
  writeFileSync(join(site, "index.html"), "<h1>Queue</h1>");
  writeFileSync(join(site, "accounts", "a.html"), "<h1>A</h1>");
  writeFileSync(join(dataDir(w.home, "queue-chart"), "secret.db"), "rows");
  await ui(async (base, cookie) => {
    const list: any = await (await fetch(`${base}/api/plugins`, { headers: { cookie } })).json();
    const page = list.plugins[0].pages[0];
    assert.equal(page.problem, null);
    assert.ok(page.builtAt);
    const r = await fetch(`${base}${page.url}`);
    assert.equal(r.status, 200, "no session needed: the link is the proof");
    assert.equal(await r.text(), "<h1>Queue</h1>");
    assert.match(r.headers.get("content-security-policy") ?? "", /^sandbox allow-scripts/);
    assert.doesNotMatch(r.headers.get("content-security-policy") ?? "", /allow-same-origin/);
    assert.equal(await (await fetch(`${base}${page.url}accounts/a.html`)).text(), "<h1>A</h1>");
    assert.equal((await fetch(`${base}${page.url}..%2Fsecret.db`)).status, 404);
    const forged = page.url.replace(/plugin-pages\/[0-9a-f]{32}/, `plugin-pages/${"0".repeat(32)}`);
    assert.equal((await fetch(`${base}${forged}`)).status, 404);
    await fetch(`${base}/api/plugins/queue-chart/off`, { method: "POST", headers: { cookie, origin: base } });
    assert.equal((await fetch(`${base}${page.url}`)).status, 404, "a plugin that's off shows no page");
  });
});

test("the person builds a page again from the UI: it runs in the background, once at a time", async () => {
  const bin = join(pluginsDir(w.home), "queue-chart", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "build"),
    '#!/bin/sh\nsleep 0.5\nmkdir -p "$CLAUDE_PLUGIN_DATA/site" && echo "<p>chart</p>" > "$CLAUDE_PLUGIN_DATA/site/index.html"\necho built\n',
    { mode: 0o755 },
  );
  await ui(async (base, cookie) => {
    const post = () => fetch(`${base}/api/plugins/queue-chart/pages/chart/refresh`, { method: "POST", headers: { cookie, origin: base } });
    const first = await post();
    assert.equal(first.status, 200);
    assert.equal(((await first.json()) as any).pages[0].refreshing, true);
    assert.equal((await post()).status, 409, "not twice at once");
    let d: any;
    for (let i = 0; i < 100; i++) {
      d = await (await fetch(`${base}/api/plugins/queue-chart`, { headers: { cookie } })).json();
      if (!d.pages[0].refreshing) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(d.pages[0].problem, null);
    assert.equal(d.history[0].status, "ok");
    assert.match(d.history[0].tail, /built/);
    assert.equal(
      (await fetch(`${base}/api/plugins/queue-chart/pages/nope/refresh`, { method: "POST", headers: { cookie, origin: base } })).status,
      404,
    );
  });
});
