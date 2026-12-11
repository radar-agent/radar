// How Radar starts its attended agents (`radar meet`'s interviewer, the lead): the command and environment are built
// the way every other start builds them (the connection's credentials, the effort through effortFor), and resuming a
// conversation is the adapter's to say. Nothing here spawns an agent: attendedCommand returns what would be run.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { CodexHarness } from "../src/harness/codex/index.ts";
import { harnessByName } from "../src/harness/index.ts";
import { ADAPTERS } from "../src/harness/registry.ts";
import { parseRoute } from "../src/harness/routes.ts";
import { attendedCommand, attendedRoute, resumable } from "../src/lead/attended.ts";
import { newestSession } from "../src/lead/fallback.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { type World, world } from "./helpers.ts";

// A stand-in `claude` on PATH, so Claude Code counts as installed; it's never run.
const BIN = mkdtempSync(join(tmpdir(), "radar-fake-claude-"));
writeFileSync(join(BIN, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
process.env.PATH = `${BIN}:${process.env.PATH ?? ""}`;
process.on("exit", () => rmSync(BIN, { recursive: true, force: true }));

let w: World;
const scratch: string[] = [];
beforeEach(() => {
  w = world();
});
afterEach(() => {
  w.cleanup();
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ctx = () => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: "human:me" });
const SHELL = {
  PATH: "/usr/bin:/bin",
  HOME: "/home/me",
  ANTHROPIC_API_KEY: "sk-ant-from-the-shell-0000",
  OPENAI_API_KEY: "sk-openai-from-the-shell-0000",
};

/** What starting `role` on `route` would run, its scratch files cleaned up afterwards. */
function build(route: string, role = "interviewer", from: NodeJS.ProcessEnv = SHELL) {
  const r = parseRoute(route);
  const c = ctx();
  // Codex's interactive command lists your own MCP servers (`codex mcp list`); here, none, without starting the CLI.
  const h = r.harness === "codex" ? new CodexHarness(c.cfg, { listMcp: () => [] }) : harnessByName(c.cfg, r.harness);
  const out = attendedCommand(c, role, { h, model: r.model, label: route, route: r, effort: r.effort }, { task: "Say hello.", from });
  const sys = out.argv.find((a) => a.endsWith(".system.md"));
  if (sys) scratch.push(dirname(sys));
  return out;
}
const after = (argv: string[], f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);

test("on claude/api the interviewer gets the vault's key, not the shell's", () => {
  setSecret(w, "human:me", "ANTHROPIC_API_KEY", "sk-ant-from-the-vault-1111");
  const { argv, env } = build("claude/api/opus@high");
  assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-from-the-vault-1111");
  assert.equal(after(argv, "--model"), "opus");
  assert.equal(env.RADAR_ROLE, "interviewer", "the hook environment is there");
});

test("on claude/api with no key in the vault, it refuses rather than starting on the shell's", () => {
  assert.throws(() => build("claude/api/opus"), /ANTHROPIC_API_KEY in Radar's vault/);
});

test("on claude/subscription a key the shell exports is withheld, so the plan pays and not the API key", () => {
  const { env } = build("claude/subscription/opus");
  assert.equal(env.ANTHROPIC_API_KEY, "");
  assert.equal(env.OPENAI_API_KEY, undefined, "credentials the harness doesn't read aren't passed at all");
});

test("on codex/openrouter it gets the key Codex's provider reads", () => {
  setSecret(w, "human:me", "OPENROUTER_API_KEY", "sk-or-from-the-vault-2222");
  const { env } = build("codex/openrouter/openai/gpt-5");
  assert.equal(env.RADAR_CODEX_KEY, "sk-or-from-the-vault-2222");
  assert.equal(env.OPENAI_API_KEY, "");
});

test("the effort reaches the command, the interviewer's as the lead's", () => {
  assert.equal(after(build("claude/subscription/opus@high").argv, "--effort"), "high");
  assert.equal(after(build("claude/subscription/opus@max", "lead").argv, "--effort"), "max");
  assert.equal(after(build("claude/subscription/opus").argv, "--effort"), undefined, "none set: the harness's own default");
});

test("the attended route takes its effort through effortFor, and never starts on a configuration that's switched off", () => {
  w.cfg = { ...w.cfg, routes: { interviewer: ["claude/subscription/opus@xhigh"] } };
  const p = attendedRoute(ctx(), "interviewer");
  assert.equal(p.effort, "xhigh");
  assert.equal(p.label, "claude/subscription/opus@xhigh");
  // Claude Code has no "minimal": that configuration can't run, and isn't started anyway.
  w.cfg = { ...w.cfg, routes: { interviewer: ["claude/subscription/opus@minimal"] } };
  assert.throws(() => attendedRoute(ctx(), "interviewer"), /switched on.*no minimal effort/);
  w.cfg = { ...w.cfg, routes: { interviewer: ["claude/subscription/opus"] }, catalog: { harnesses: { claude: { enabled: false } } } };
  assert.throws(() => attendedRoute(ctx(), "interviewer"), /Claude Code is switched off/);
});

test("whether the lead resumes is its adapter's to say, never its name", () => {
  for (const a of ADAPTERS) assert.equal(resumable(a.name), a.supports.resume && Boolean(a.sessionLog), a.name);
  assert.equal(resumable("claude"), true, "Claude Code resumes, as before");
});

test("the newest conversation is read from where the adapter says conversations go", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-claude-config-"));
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    assert.equal(newestSession(w, "claude"), null, "no conversations yet");
    const projects = join(dir, "projects", w.home.root.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(projects, { recursive: true });
    writeFileSync(join(projects, "old-one.jsonl"), "{}\n");
    writeFileSync(join(projects, "new-one.jsonl"), "{}\n");
    writeFileSync(join(projects, "notes.txt"), "not a conversation\n");
    const past = new Date(Date.now() - 3_600_000);
    utimesSync(join(projects, "old-one.jsonl"), past, past);
    assert.equal(newestSession(w, "claude"), "new-one");
    // pi names its files <time>_<id>.jsonl, not by id alone: no guessing.
    assert.equal(newestSession(w, "pi"), null);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
