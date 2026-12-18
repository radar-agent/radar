// The command line's shape: one command per file under src/cli/commands/, at the path its name spells, every one in
// the registry (commands/index.ts), every help entry placed in `radar help` exactly once, and every spelling people
// type finding its command.
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { type Command, resolve } from "../src/cli/command.ts";
import { COMMANDS, commands, ROOT } from "../src/cli/commands/index.ts";
import { helpFor, helpText, sections, sectionText } from "../src/cli/help.ts";
import { APP_ROOT } from "../src/lib/home.ts";

const DIR = join(APP_ROOT, "src", "cli", "commands");
/** Files under commands/ that hold no command: the registry, the factories of the commands made with the list they read
 *  (help, find), a folder's shared helpers. */
const NOT_COMMANDS = new Set(["index.ts", "help.ts", "find.ts", "shared.ts"]);

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") && !NOT_COMMANDS.has(f) ? [p] : [];
  });

const entries = (c: Command) => (c.help === undefined ? [] : typeof c.help === "string" ? [c.help] : c.help);

test("each file under commands/ is one command, named by its path, and in the registry", async () => {
  const registered = new Set(COMMANDS); // core's: a module's commands live in its own folder
  for (const file of walk(DIR)) {
    const rel = relative(DIR, file).replace(/\.ts$/, "");
    const { default: c } = (await import(pathToFileURL(file).href)) as { default: Command };
    assert.ok(c && typeof c.run === "function", `${rel}.ts exports a command`);
    assert.equal(c.name, rel === "root" ? "" : rel.split("/").join(" "), `${rel}.ts is the command its path spells`);
    assert.ok(registered.has(c), `${rel}.ts is listed in commands/index.ts`);
  }
  assert.equal(ROOT.name, "");
});

test("no two commands share a name or another spelling", () => {
  const seen = new Map<string, string>();
  for (const c of commands())
    for (const n of [c.name, ...(c.aliases ?? [])]) {
      assert.ok(!seen.has(n), `"${n}" is both ${seen.get(n)} and ${c.name}`);
      seen.set(n, c.name || "(root)");
    }
});

test("every help entry is placed in radar help exactly once, and every placement is an entry", () => {
  const placed = new Map<string, number>();
  for (const s of sections())
    for (const e of s.entries) if (typeof e === "string") placed.set(e.includes("#") ? e : `${e}#1`, (placed.get(e) ?? 0) + 1);
  const byName = new Map(commands().map((c) => [c.name, c]));
  for (const [ref, n] of placed) {
    const [name = "", i = "1"] = ref.split("#");
    assert.equal(n, 1, `${ref} is placed ${n} times`);
    assert.ok(byName.has(name), `radar help places ${ref}, which no command is`);
    assert.ok(entries(byName.get(name) as Command)[Number(i) - 1] !== undefined, `${name} has no help entry ${i}`);
  }
  for (const c of commands()) {
    if (c.hidden) assert.equal(entries(c).length, 0, `${c.name} is hidden but has help`);
    if (c.group)
      assert.ok(
        sections().some((s) => s.id === c.group),
        `${c.name}'s group ${c.group} is no section of radar help`,
      );
    else
      for (let i = 1; i <= entries(c).length; i++)
        assert.ok(placed.has(`${c.name}#${i}`), `${c.name}'s help entry ${i} isn't in radar help`);
  }
  assert.doesNotThrow(() => helpText(commands()));
});

test("every command an agent may type can be looked up: radar <command> --help and radar help <command> find it", () => {
  const all = commands();
  for (const c of all) {
    if (c.hidden || !c.name) continue;
    assert.doesNotMatch(helpFor(all, c.name), /isn't in radar help/, `radar ${c.name} --help finds nothing`);
  }
  const help = resolve(all, ["help", "rule", "depart"]);
  assert.deepEqual(help && { name: help.command.name, pos: help.pos }, { name: "help", pos: ["rule", "depart"] });
  assert.match(helpFor(all, "rule"), /radar rule depart <rule id>/, "a noun's help lists its verbs");
});

test("the words people type find the command they always found", () => {
  const at = (...pos: string[]) => {
    const r = resolve(commands(), pos);
    return r && { name: r.command.name, pos: r.pos };
  };
  assert.deepEqual(at("pr", "list", "--x"), { name: "pr list", pos: ["--x"] });
  assert.deepEqual(at("pr"), { name: "pr", pos: [] });
  assert.deepEqual(at("pr", "nonsense"), { name: "pr", pos: ["nonsense"] }, "a noun gets a verb it doesn't have, to refuse it");
  assert.deepEqual(at("machines", "list"), { name: "machine list", pos: [] }, "a noun's other spelling takes its verbs");
  assert.deepEqual(at("roles"), { name: "role", pos: [] });
  assert.deepEqual(at("stream", "ls"), { name: "stream list", pos: [] }, "a verb's other spelling");
  assert.deepEqual(at("secret", "delete", "X"), { name: "secret rm", pos: ["X"] });
  assert.deepEqual(at("models", "server", "add", "x"), { name: "models server add", pos: ["x"] });
  assert.deepEqual(at("ask", "escalate", "ask-12"), { name: "ask escalate", pos: ["ask-12"] });
  assert.deepEqual(at("ask", "escalate", "this?"), { name: "ask", pos: ["escalate", "this?"] }, "otherwise it's a question");
  assert.deepEqual(at("--help"), { name: "help", pos: [] });
  assert.equal(at("bogus"), null);
});

test("radar <command> --help shows that command's entries under their section", () => {
  assert.match(helpFor(commands(), "pr list"), /^pull requests[^\n]*\n {2}radar pr list/);
  assert.match(helpFor(commands(), "pr"), /radar pr list[\s\S]*radar pr show/, "a noun shows all its verbs");
  assert.match(helpFor(commands(), "pr drop"), /radar pr drop/, "a verb documented on another's line");
  assert.match(helpFor(commands(), "hook"), /isn't in radar help/);
  assert.equal(helpFor(commands(), ""), helpText(commands()));
  assert.equal(helpFor(commands(), "help"), helpText(commands()));
  assert.match(sectionText(commands(), "pr"), /^\n.*radar pr list/s);
});
