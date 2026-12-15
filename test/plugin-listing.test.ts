// A plugin's switch (on, off) and how it lists itself on the Plugins page: its listing read from metadata.radar, Codex's
// interface block or Claude Code's own fields, and the warnings for a listing that points at nothing.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { listSkills } from "../src/context/skills.ts";
import { listing } from "../src/plugins/listing.ts";
import { findPlugin, listPlugins, pluginLayers, pluginsDir, readAll, setBuiltInDir } from "../src/plugins/plugins.ts";
import { SourceError, setEnabled } from "../src/plugins/sources.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
  setBuiltInDir(join(w.dir, "no-built-in-plugins"));
});
afterEach(() => {
  setBuiltInDir(null);
  w.cleanup();
});

function got(name: string) {
  const p = findPlugin(w.home, name);
  assert.ok(p, name);
  return p;
}

function plugin(name: string, json: Record<string, unknown> = {}, files: Record<string, string> = {}) {
  const root = join(pluginsDir(w.home), name);
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name, description: `The ${name} plugin.`, ...json }));
  mkdirSync(join(root, "skills", "make"), { recursive: true });
  writeFileSync(join(root, "skills", "make", "SKILL.md"), "---\nname: make\ndescription: Makes things.\n---\nSteps.\n");
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

test("a plugin switched off is still listed, but its skills aren't used until it's on again", () => {
  plugin("toolkit");
  assert.ok(listSkills(w.home).some((s) => s.name === "toolkit:make"));

  assert.equal(setEnabled(w, "human:me", "toolkit", false), true);
  assert.equal(readAll(w.home).plugins[0]?.enabled, false);
  assert.equal(findPlugin(w.home, "toolkit")?.enabled, false);
  assert.deepEqual(listPlugins(w.home), []);
  assert.deepEqual(pluginLayers(w.home), []);
  assert.ok(!listSkills(w.home).some((s) => s.name === "toolkit:make"));
  assert.equal(setEnabled(w, "human:me", "toolkit", false), false, "already off");

  setEnabled(w, "human:me", "toolkit", true);
  assert.ok(listSkills(w.home).some((s) => s.name === "toolkit:make"));
  const kinds = w.db
    .prepare("SELECT kind FROM events WHERE kind LIKE 'plugin_o%' ORDER BY seq")
    .all()
    .map((r) => (r as { kind: string }).kind);
  assert.deepEqual(kinds, ["plugin_off", "plugin_on"]);
});

test("the lead may switch a plugin off; only the person switches one on; a worker does neither", () => {
  plugin("toolkit");
  assert.throws(() => setEnabled(w, "agent:builder", "toolkit", false), SourceError);
  setEnabled(w, "agent:lead", "toolkit", false);
  assert.throws(() => setEnabled(w, "agent:lead", "toolkit", true), /person's/);
  setEnabled(w, "human:me via ui", "toolkit", true);
  assert.equal(findPlugin(w.home, "toolkit")?.enabled, true);
  assert.throws(() => setEnabled(w, "human:me", "nothing", false), /no plugin nothing/);
});

test("a listing comes from metadata.radar, with links from Claude Code's fields and the icon found by name", () => {
  plugin(
    "queue-chart",
    {
      version: "1.2.0",
      author: { name: "Sam Example", url: "https://example.com/sam" },
      homepage: "https://example.com/queue-chart",
      repository: "git+https://github.com/example/queue-chart.git",
      license: "MIT",
      keywords: ["github", "charts"],
      metadata: {
        radar: {
          displayName: "Queue Chart",
          tagline: "Your open pull requests, week by week.",
          category: "dashboards",
          color: "#21cc76",
          useFor: ["Seeing whether the review queue is shrinking"],
          examples: ["Make this week's queue chart"],
          links: { docs: "https://example.com/queue-chart/docs" },
          privacy: "Reads pull requests with gh; sends nothing anywhere.",
        },
      },
    },
    { "icon.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>", "README.md": "# Queue Chart\n\nHow to use it." },
  );
  const l = listing(got("queue-chart"));
  assert.equal(l.displayName, "Queue Chart");
  assert.equal(l.tagline, "Your open pull requests, week by week.");
  assert.equal(l.category, "dashboards");
  assert.equal(l.icon, "icon.svg");
  assert.equal(l.author?.name, "Sam Example");
  assert.deepEqual(
    l.links.map((x) => [x.label, x.url]),
    [
      ["Website", "https://example.com/queue-chart"],
      ["GitHub", "https://github.com/example/queue-chart"],
      ["Sam Example", "https://example.com/sam"],
      ["Docs", "https://example.com/queue-chart/docs"],
    ],
  );
  assert.match(l.readme ?? "", /How to use it/);
});

test("a plugin that says nothing for Radar still lists: from Codex's interface, or its name and description", () => {
  plugin("bare-one");
  const bare = listing(got("bare-one"));
  assert.equal(bare.displayName, "Bare One");
  assert.equal(bare.tagline, "The bare-one plugin.");
  assert.equal(bare.category, "other");
  assert.equal(bare.icon, null);

  plugin("codex-one", {
    interface: {
      displayName: "Codex One",
      shortDescription: "Short.",
      category: "Writing",
      brandColor: "#123456",
      websiteURL: "https://example.com",
    },
  });
  const cx = listing(got("codex-one"));
  assert.equal(cx.displayName, "Codex One");
  assert.equal(cx.tagline, "Short.");
  assert.equal(cx.category, "writing");
  assert.equal(cx.color, "#123456");
  assert.equal(cx.links[0]?.url, "https://example.com");
});

test("a listing that names a missing icon, a non-picture or an unknown category is warned about", () => {
  plugin("odd", { metadata: { radar: { icon: "logo.svg", screenshots: ["notes.txt"], category: "toys" } } }, { "notes.txt": "hi" });
  const says = findPlugin(w.home, "odd")?.problems.map((p) => p.says) ?? [];
  assert.ok(says.some((s) => /icon: logo.svg isn't in the plugin/.test(s)));
  assert.ok(says.some((s) => /screenshots: notes.txt isn't a picture/.test(s)));
  assert.ok(says.some((s) => /category: toys isn't one of/.test(s)));
});
