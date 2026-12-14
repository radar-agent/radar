// A run on a worker machine gets its role's skills: the hub's prompt names each by the hub's path, so the hub sends
// the folders and the worker machine writes them into its own home and points the prompt there.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { compile, skillsIndex, skillsSection } from "../src/context/compile.ts";
import { ensureHome, homeAt } from "../src/lib/home.ts";
import { packSkills, unpackSkills } from "../src/node/skills.ts";
import { type World, world } from "./helpers.ts";

let w: World;
afterEach(() => w?.cleanup());

test("a worker machine's run can read every skill its prompt names, at a path that exists there", () => {
  w = world();
  // One of the app's skills, and one of the person's on the hub, with a file beside its SKILL.md.
  const mine = join(w.home.skills, "catalog-terms");
  mkdirSync(join(mine, "refs"), { recursive: true });
  writeFileSync(
    join(mine, "SKILL.md"),
    "---\nname: catalog-terms\ndescription: How technicians name their work\n---\nRead refs/verbs.md.\n",
  );
  writeFileSync(join(mine, "refs", "verbs.md"), "prune, transplant, tag\n");
  const role = { skills: ["research", "catalog-terms"] };
  const system = `## Role\nResearch.\n${skillsIndex(w.home, role)}`;
  assert.match(system, /research:.*\(`radar skill research`; its folder: \S*research\)/, "the hub's prompt names the hub's path");

  const node = ensureHome(homeAt(join(w.dir, "box")));
  const shipped = JSON.parse(JSON.stringify(packSkills(w.home, role))) as ReturnType<typeof packSkills>; // as it crosses the wire
  assert.deepEqual(
    shipped.map((s) => s.name),
    ["catalog-terms", "research"],
  );
  const [here] = unpackSkills(node, shipped, system);

  const named = [...(here ?? "").matchAll(/its folder: (\S+)\)/g)].map((m) => m[1] as string);
  assert.equal(named.length, 2);
  for (const p of named) {
    assert.ok(p.startsWith(node.skills), `${p} is in the worker machine's own home`);
    assert.ok(existsSync(p), `${p} exists there`);
  }
  assert.equal(
    readFileSync(join(node.skills, "catalog-terms", "refs", "verbs.md"), "utf8"),
    "prune, transplant, tag\n",
    "the files beside it too",
  );
  assert.ok(!(here ?? "").includes(w.home.skills), "no hub path is left");
});

test("a shipped skill can't write outside the worker machine's skills folder", () => {
  w = world();
  const node = ensureHome(homeAt(join(w.dir, "box")));
  unpackSkills(node, [
    { name: "../roles", from: "/hub/skills/x", files: { "SKILL.md": "x" } },
    { name: "ok", from: "/hub/skills/ok", files: { "../../vault.env": "x", "/etc/x": "x", "SKILL.md": "fine" } },
  ]);
  assert.ok(!existsSync(join(node.root, "vault.env")));
  assert.ok(!existsSync(join(node.root, "roles", "SKILL.md")));
  assert.equal(readFileSync(join(node.skills, "ok", "SKILL.md"), "utf8"), "fine");
});

test("a plugin's skill is shipped to a folder of its own name, the colon spelled out, and the prompt points there", () => {
  w = world();
  const node = ensureHome(homeAt(join(w.dir, "box")));
  const [prompt] = unpackSkills(
    node,
    [{ name: "demo-video:narrate", from: "/hub/plugins/demo-video/skills/narrate", files: { "SKILL.md": "narrate" } }],
    "its folder: /hub/plugins/demo-video/skills/narrate",
  );
  assert.equal(readFileSync(join(node.skills, "demo-video--narrate", "SKILL.md"), "utf8"), "narrate");
  assert.equal(prompt, `its folder: ${join(node.skills, "demo-video--narrate")}`);
  unpackSkills(node, [{ name: "a:b:c", from: "/x", files: { "SKILL.md": "x" } }]);
  assert.ok(!existsSync(join(node.skills, "a--b:c")), "one plugin prefix, no more");
});

test("a role's skills go into its prompt in full while they're small, so a model that wouldn't open a file still has them", () => {
  w = world();
  const research = skillsSection(w.home, { skills: ["research"] });
  assert.match(research, /### Skill: research[\s\S]*Every claim gets a source/, "the instructions themselves");
  assert.doesNotMatch(research, /`radar skill research`/, "not a pointer to them");

  // A big skill of the person's: the index, read on demand.
  const big = join(w.home.skills, "style-guide");
  mkdirSync(big, { recursive: true });
  writeFileSync(join(big, "SKILL.md"), `---\nname: style-guide\ndescription: The house style\n---\n${"Write plainly. ".repeat(600)}`);
  const both = skillsSection(w.home, { skills: ["research", "style-guide"] });
  assert.match(both, /- style-guide: The house style \(`radar skill style-guide`; its folder: \S*style-guide\)/);

  // On a worker machine the folder it names is that machine's copy.
  const node = ensureHome(homeAt(join(w.dir, "box")));
  const [here] = unpackSkills(node, JSON.parse(JSON.stringify(packSkills(w.home, { skills: ["research"] }))), research);
  assert.match(here ?? "", new RegExp(`Its folder: ${join(node.skills, "research").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`));
});

test("skills in full that don't fit the context budget fall back to the index before anything is cut", () => {
  w = world();
  mkdirSync(w.home.roles, { recursive: true });
  writeFileSync(
    join(w.home.roles, "tight.md"),
    "---\ndescription: x\ntools: [read]\nread_only: true\nskills: [research, writing, handoff]\nbudget: 1100\n---\nAnswer briefly.\n",
  );
  const c = compile({ db: w.db, home: w.home }, { role: "tight", task: "Compare two vendors", dryRun: true });
  const skills = c.sections.find((s) => s.name === "skills");
  assert.ok(skills?.trimmed);
  assert.match(skills?.text ?? "", /- research: .*`radar skill research`/, "the index, whole");
});
