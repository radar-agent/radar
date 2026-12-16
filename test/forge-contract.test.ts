// Every git host adapter (src/forge/registry.ts) against what core relies on (src/forge/adapter.ts, src/forge/README.md),
// and core against the rule that it never asks which forge it's talking to.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { type Forge, ForgeError } from "../src/forge/forge.ts";
import { forgeProblem } from "../src/forge/hosts.ts";
import { ADAPTERS, forgeAdapter, publicForge } from "../src/forge/registry.ts";
import { FORGE_KINDS, type ForgeKind } from "../src/lib/config-sections.ts";

const ROOT = join(import.meta.dirname, "..");
const SRC = join(ROOT, "src");
const ADAPTER_DIRS = ADAPTERS.map((a) => `src/forge/${a.name}/`);

/** Files outside an adapter's folder that may import from one, each with why. */
const EXCEPTIONS: Record<string, string> = {
  "src/forge/registry.ts": "the list of adapters",
  "src/cli/dispatch.ts": "the read-only GitHub token agents may hold is a GitHub feature with its own setting (agentGithubToken)",
  "src/lead/attended.ts": "the same read-only GitHub token",
  "src/conductor/worker-api.ts": "the same read-only GitHub token",
  "src/onboarding/doctor.ts": "the same read-only GitHub token",
};

const METHODS: (keyof Forge)[] = [
  "poll",
  "mergeability",
  "details",
  "prState",
  "mergeBuild",
  "reply",
  "resolve",
  "comment",
  "review",
  "rerunFailed",
  "label",
  "repoForPr",
  "openPr",
  "closePr",
  "readyPr",
  "editPr",
  "attach",
];

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

test("every config kind has exactly one adapter, and every adapter's kinds are config kinds", () => {
  const served = ADAPTERS.flatMap((a) => a.kinds);
  assert.deepEqual([...served].sort(), [...FORGE_KINDS].sort());
  assert.equal(new Set(served).size, served.length, "no kind is served twice");
  for (const k of FORGE_KINDS) assert.ok(forgeAdapter(k).kinds.includes(k));
  assert.throws(() => forgeAdapter("bitbucket"), ForgeError);
});

test("each adapter lives in its own folder and says what core asks it", () => {
  for (const a of ADAPTERS) {
    assert.ok(existsSync(join(SRC, "forge", a.name, "adapter.ts")), `${a.name}: src/forge/${a.name}/adapter.ts`);
    for (const k of a.kinds) assert.ok(a.label(k).trim(), `${a.name}: a label for ${k}`);
    assert.ok(a.auth === "token" || a.auth === "login", `${a.name}: auth`);
    if (a.follows) assert.ok(a.hookEvents.trim(), `${a.name}: which webhook events to send`);
    for (const [alias, host] of Object.entries(a.publicHosts ?? {}))
      assert.equal(publicForge(alias, () => [])?.host, host, `${a.name}: ${alias} is ${host} with no entry`);
  }
});

test("an adapter that follows PRs connects to a Forge with every call; one that doesn't refuses with a ForgeError", () => {
  for (const a of ADAPTERS)
    for (const kind of a.kinds) {
      // Connecting makes no request: the first call does.
      const o = { kind, host: "git.example.test", token: a.auth === "token" ? "a-token" : undefined };
      if (!a.follows) {
        assert.throws(() => a.connect(o), ForgeError, `${kind}: doesn't follow PRs`);
        continue;
      }
      const f = a.connect(o);
      assert.equal(f.kind, kind, `${kind}: its Forge says which kind it is`);
      assert.equal(f.host, "git.example.test");
      for (const m of METHODS) assert.equal(typeof f[m], "function", `${kind}: ${m}`);
      assert.ok(f.caps, `${kind}: says what it can do`);
    }
});

test("an entry is checked by its adapter: a token adapter needs a secret, an account needs a CLI login", () => {
  for (const a of ADAPTERS)
    for (const kind of a.kinds) {
      const bare = forgeProblem({ host: "git.example.test", kind });
      if (a.auth === "token") assert.match(bare ?? "", /needs secret/, `${kind}: no token, no entry`);
      else assert.equal(bare, null, `${kind}: its CLI's login is enough`);
      const user = forgeProblem({ host: "git.example.test", kind, user: "me", ...(a.auth === "token" ? { secret: "T" } : {}) });
      if (a.auth === "login") assert.equal(user, null);
      else assert.match(user ?? "", /only for/);
    }
});

test("core never asks which forge it is: no adapter's folder imported, no kind compared, outside the adapters", () => {
  const bad: string[] = [];
  const kinds = FORGE_KINDS.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const compare = new RegExp(`(kind|\\.kind)\\s*[!=]==?\\s*"(${kinds})"|"(${kinds})"\\s*[!=]==?\\s*[\\w.]*kind`);
  for (const p of walk(SRC)) {
    const rel = relative(ROOT, p).split("\\").join("/");
    if (ADAPTER_DIRS.some((d) => rel.startsWith(d))) continue;
    const text = readFileSync(p, "utf8");
    if (!EXCEPTIONS[rel])
      for (const m of text.matchAll(/from "([^"]+)"/g)) {
        const spec = m[1] as string;
        if (!spec.startsWith(".")) continue;
        const target = relative(ROOT, join(p, "..", spec))
          .split("\\")
          .join("/");
        if (ADAPTER_DIRS.some((d) => target.startsWith(d))) bad.push(`${rel} imports ${target}: ask the adapter (src/forge/registry.ts)`);
      }
    text.split("\n").forEach((line, i) => {
      if (compare.test(line)) bad.push(`${rel}:${i + 1} compares a forge kind: ${line.trim()}`);
    });
  }
  assert.deepEqual(bad, []);
});

test("the default forge is the first adapter's, on its own public host", () => {
  const first = ADAPTERS[0];
  assert.ok(first?.follows && first.publicHosts, "the first adapter follows PRs on a host it knows unasked");
  assert.equal(publicForge("git.example.test", () => [])?.kind, undefined, "an unknown host is no forge");
  assert.equal(
    publicForge("ghe.example.test", (a) => (a === first ? ["ghe.example.test"] : []))?.kind,
    first.kinds[0] as ForgeKind,
    "a host found on this machine",
  );
});
