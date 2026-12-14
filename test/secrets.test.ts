import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setupProblems } from "../src/context/situation.ts";
import { event } from "../src/data/db.ts";
import { adapter } from "../src/harness/registry.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { agentEnv, withheld } from "../src/lib/agent-env.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { createLogger } from "../src/lib/log.ts";
import { exposed, redact, setKnown } from "../src/lib/redact.ts";
import { decide } from "../src/policy/policy.ts";
import { installEnv } from "../src/pool/registries.ts";
import { loadRole } from "../src/roles/roles.ts";
import {
  allValues,
  deleteSecret,
  importDotenv,
  keychainSessionFile,
  keychainSetLine,
  listSecrets,
  PART_BYTES,
  readSecret,
  securitySaid,
  setSecret,
  splitValue,
  vaultFile,
} from "../src/secrets/vault.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => {
  setKnown(new Map());
  w.cleanup();
});

const TOKEN = "xoxb-1111-2222-abcdefghijklmnop";

test("the vault keeps values in a 0600 file (or the keychain) and only names and tails in the database", () => {
  const m = setSecret(w, "human:me", "SLACK_BOT_TOKEN", `${TOKEN}\n`);
  assert.equal(m.source, "file");
  assert.equal(m.tail, "mnop");
  assert.equal(statSync(vaultFile(w.home)).mode & 0o777, 0o600);
  assert.equal(readSecret(w, "SLACK_BOT_TOKEN").value, TOKEN);
  const row =
    JSON.stringify(w.db.prepare("SELECT * FROM secrets").all()) + JSON.stringify(w.db.prepare("SELECT payload FROM events").all());
  assert.ok(!row.includes(TOKEN), "no value in the database or the event log");
  assert.ok(listSecrets(w.db)[0]?.last_used_at, "reading marks it used");
  // References are resolved each time and never copied.
  setSecret(w, "human:me", "LINEAR_API_KEY", "cmd:printf lin_api_fromacommand123456");
  assert.equal(readSecret(w, "LINEAR_API_KEY").value, "lin_api_fromacommand123456");
  assert.ok(!readFileSync(vaultFile(w.home), "utf8").includes("lin_api"));
  assert.throws(() => setSecret(w, "human:me", "lower", "x"), /UPPER_SNAKE_CASE/);
  assert.ok(deleteSecret(w, "human:me", "SLACK_BOT_TOKEN"));
  assert.equal(readSecret(w, "SLACK_BOT_TOKEN").value, null);
  assert.ok(!readFileSync(vaultFile(w.home), "utf8").includes(TOKEN));
});

test("importing a .env moves real values in and skips placeholders and blanks", () => {
  const f = join(w.dir, "old.env");
  writeFileSync(
    f,
    `# comment\nSLACK_USER_TOKEN=xoxp-replace-me\nLINEAR_API_KEY=\nexport OPENAI_API_KEY="sk-proj-abcdefghijklmnopqrstuvwxyz"\nINTERCOM_REGION=us        # us | eu\n`,
  );
  const r = importDotenv(w, "human:me", f);
  assert.deepEqual(r.imported.sort(), ["INTERCOM_REGION", "OPENAI_API_KEY"]);
  assert.deepEqual(
    r.skipped.map((s) => s.name),
    ["SLACK_USER_TOKEN"],
  );
  assert.equal(readSecret(w, "INTERCOM_REGION").value, "us");
});

test("redaction replaces known values with their names and masks token shapes, in logs and events too", () => {
  setSecret(w, "human:me", "SLACK_BOT_TOKEN", TOKEN);
  setSecret(w, "human:me", "DATADOG_API_KEY", "0123456789abcdef0123456789abcdef");
  setKnown(allValues(w));
  assert.equal(redact(`token=${TOKEN} dd=0123456789abcdef0123456789abcdef`), "token=«SLACK_BOT_TOKEN» dd=«DATADOG_API_KEY»");
  assert.equal(
    redact("ghp_abcdefghijklmnopqrstuvwxyz0123456789 and Authorization: Bearer abcdefghijklmnop1234"),
    "«redacted» and Authorization: Bearer «redacted»",
  );
  assert.deepEqual(exposed(`echo ${TOKEN}`), ["SLACK_BOT_TOKEN"]);
  event(w.db, "agent:x", "note", null, { text: `saw ${TOKEN}` });
  assert.match((w.db.prepare("SELECT payload FROM events WHERE kind = 'note'").get() as { payload: string }).payload, /«SLACK_BOT_TOKEN»/);
  const log = createLogger({ dir: w.home.logs, proc: "t", console: "off" });
  log.info("x", `got ${TOKEN}`, { header: `Bearer ${TOKEN}` });
  const line = readFileSync(join(w.home.logs, "t.jsonl"), "utf8");
  assert.ok(!line.includes(TOKEN));
});

test("agents start from an allowlist, not a copy of the person's environment", () => {
  const from = {
    PATH: "/bin",
    HOME: "/h",
    LANG: "en",
    GH_TOKEN: "ghp_x",
    OPENAI_API_KEY: "sk-x",
    SLACK_USER_TOKEN: "xoxp",
    ANTHROPIC_API_KEY: "sk-ant-x",
    RADAR_HOME: "/r",
    MY_TOOL_DIR: "/t",
  };
  const claude = agentEnv(adapter("claude").env, { RADAR_TICKET: "rd-1" }, { from });
  assert.deepEqual(Object.keys(claude).sort(), [
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
    "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB",
    "HOME",
    "LANG",
    "PATH",
    "RADAR_HOME",
    "RADAR_TICKET",
  ]);
  assert.equal(claude.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, "1", "Claude Code keeps its own login out of Bash and hooks");
  const pi = agentEnv(adapter("pi").env, {}, { from, pass: ["MY_TOOL_DIR"] });
  assert.equal(pi.OPENAI_API_KEY, "sk-x", "pi needs its provider's key");
  assert.equal(pi.MY_TOOL_DIR, "/t");
  assert.equal(pi.GH_TOKEN, undefined);
  assert.deepEqual(withheld(adapter("claude").env, { from }), ["GH_TOKEN", "OPENAI_API_KEY", "SLACK_USER_TOKEN"]);
  const codex = agentEnv(adapter("codex").env, {}, { from });
  assert.equal(codex.OPENAI_API_KEY, "sk-x", "Codex may log in with an OpenAI key");
  assert.equal(codex.ANTHROPIC_API_KEY, undefined, "but never gets another harness's");
  const dev = agentEnv(adapter("claude").env, {}, { from: { ...from, RADAR_UI_TOKEN: "dev" }, pass: ["RADAR_UI_TOKEN"] });
  assert.equal(dev.RADAR_UI_TOKEN, undefined, "the web UI's session is the person's: never passed, even when asked to");
});

test("the guardrails refuse every known route to a credential, and leave ordinary commands alone", () => {
  const coder = loadRole(w.home, "coder");
  const bash = (command: string) => decide({ tool: "bash", name: "Bash", input: { command }, cwd: "/tmp/slot" }, coder, w.home);
  const read = (file_path: string) => decide({ tool: "read", name: "Read", input: { file_path }, cwd: "/tmp/slot" }, coder, w.home);
  for (const cmd of [
    "radar secret list",
    "radar secret set X",
    "gh auth token",
    "gh auth status --show-token",
    "git credential fill",
    "printf 'host=github.com\\n' | git credential-osxkeychain get",
    "security find-generic-password -s radar -w",
    "op read op://v/i/f",
    "cat ~/.npmrc",
    "cat $HOME/.config/gh/hosts.yml",
    "cat /Users/someone/.netrc",
    `cat ${join(w.home.root, "vault.env")}`,
    "printenv",
    "printenv GH_TOKEN",
    "env",
    "env | grep TOKEN",
    "export -p",
    "declare -px",
    "set",
    "ps eww",
    "ps -E -p 1",
    "cat /proc/1/environ",
  ])
    assert.equal(bash(cmd).allow, false, cmd);
  for (const cmd of [
    "env FOO=1 node x.js",
    "ps aux",
    "ps -ef",
    "cat .npmrc",
    "pnpm test",
    "radar deps -- pnpm add zod",
    "git status",
    "set -euo pipefail; pnpm build",
  ])
    assert.equal(bash(cmd).allow, true, cmd);
  for (const p of [
    "/Users/someone/.npmrc",
    "/home/x/.config/gh/hosts.yml",
    "/Users/someone/.aws/credentials",
    join(w.home.root, "vault.env"),
  ])
    assert.equal(read(p).allow, false, p);
  assert.equal(read("/tmp/slot/.npmrc").allow, true, "a repo's own .npmrc carries no credentials");
});

test("a registry token can live in the vault; installs get it, nothing else does", () => {
  setSecret(w, "human:me", "GH_PACKAGES_TOKEN", "ghp_registrytokenvalue0000000000000000");
  const env = installEnv(w.home, { registries: [{ host: "npm.pkg.github.com", tokenSecret: "GH_PACKAGES_TOKEN" }] }, w.db);
  assert.equal(env["npm_config_//npm.pkg.github.com/:_authToken"], "ghp_registrytokenvalue0000000000000000");
});

test("a secret an agent saw is a problem until it's replaced, and the lead hears about it", () => {
  setSecret(w, "human:me", "SLACK_BOT_TOKEN", TOKEN);
  const before = (w.db.prepare("SELECT COALESCE(MAX(seq),0) AS s FROM events").get() as { s: number }).s;
  w.db.prepare("UPDATE secrets SET set_at = set_at - 1000").run();
  event(w.db, "agent:worker-rd-1", "secret_exposed", "rd-1", { name: "SLACK_BOT_TOKEN" });
  const cfg = { ...DEFAULT_CONFIG, prWatch: "off" as const };
  assert.ok(setupProblems(w.db, w.home, cfg).some((p) => /SLACK_BOT_TOKEN showed up in rd-1's output/.test(p)));
  assert.match(
    leadEvents(w.db, before)
      .items.map((i) => i.text)
      .join("\n"),
    /SLACK_BOT_TOKEN showed up in rd-1's output/,
  );
  setSecret(w, "human:me", "SLACK_BOT_TOKEN", "xoxb-9999-8888-rotatedvaluehere");
  assert.ok(!setupProblems(w.db, w.home, cfg).some((p) => /SLACK_BOT_TOKEN/.test(p)), "rotating it clears the problem");
  event(w.db, "agent:worker-rd-2", "secret_exposed", "rd-2", { name: "SLACK_BOT_TOKEN" });
  assert.ok(
    setupProblems(w.db, w.home, cfg).some((p) => /SLACK_BOT_TOKEN showed up in rd-2's output/.test(p)),
    "a later exposure counts again",
  );
  deleteSecret(w, "human:me", "SLACK_BOT_TOKEN");
  assert.ok(!setupProblems(w.db, w.home, cfg).some((p) => /SLACK_BOT_TOKEN/.test(p)), "deleting it clears the problem too");
});

test("a keychain update changes only the value: setting the access list again makes macOS ask for the keychain password", () => {
  const create = keychainSetLine("radar:/h", "MCP_X_ACCESS", "tok-one-123456", false, "/h/radar.keychain-db");
  assert.match(create, /-T \/usr\/bin\/security/, "a new item trusts /usr/bin/security, so reading it never prompts");
  assert.doesNotMatch(create, / -U /);
  const update = keychainSetLine("radar:/h", "MCP_X_ACCESS", "tok-two-654321", true, "/h/radar.keychain-db");
  assert.match(update, /^add-generic-password -U /);
  assert.doesNotMatch(update, / -T /, "an update that passes -T changes the access list, which prompts");
  assert.match(update, /"\/h\/radar\.keychain-db"\n$/, "always Radar's own keychain, never the login keychain");
});

test("a value too long for one security line is cut into parts on character boundaries, and security's errors never echo it", () => {
  const long = `${"a".repeat(PART_BYTES - 1)}é${"b".repeat(PART_BYTES * 2)}`;
  const parts = splitValue(long);
  assert.equal(parts.join(""), long);
  assert.ok(parts.every((p) => Buffer.byteLength(p) <= PART_BYTES));
  assert.equal(parts[0]?.endsWith("a"), true, "é isn't split across two parts");
  assert.throws(() => keychainSetLine("radar:/h", "MCP_X_TOKENS", long, false, "/h/k"), /can't take MCP_X_TOKENS in one line/);
  const token = "eyJhbGciOiJSUzI1NiJ9.secret-token-body-0123456789";
  const said = securitySaid(`security: unknown command "${token.slice(5)}"\nsecurity: returned 1`, token);
  assert.doesNotMatch(said, /secret-token-body/);
  assert.match(said, /^security: unknown command/);
  assert.doesNotMatch(securitySaid(`security: unknown command "${token.slice(9)}`, token), /token-body/, "an unclosed quote too");
});

test("an agent can't read Radar's keychain", () => {
  const coder = loadRole(w.home, "coder");
  for (const f of ["radar.keychain-db"]) {
    const file_path = join(w.home.root, f);
    assert.equal(decide({ tool: "read", name: "Read", input: { file_path }, cwd: "/tmp/slot" }, coder, w.home).allow, false, f);
    const command = `cat ${file_path}`;
    assert.equal(decide({ tool: "bash", name: "Bash", input: { command }, cwd: "/tmp/slot" }, coder, w.home).allow, false, command);
  }
});

test("on macOS, Radar makes its own keychain, keeps its password in the login keychain, and stores a token refreshed twice without a prompt", {
  skip: process.platform !== "darwin" || !existsSync("/usr/bin/security"),
}, () => {
  const sec = (...args: string[]) => execFileSync("/usr/bin/security", args, { timeout: 15_000, stdio: "pipe" }).toString();
  const kc = join(w.dir, "radar-test.keychain-db");
  const login = join(w.dir, "login-test.keychain-db"); // stands in for the login keychain: the real one is never touched
  sec("create-keychain", "-p", "login-test", login);
  const env = {
    RADAR_VAULT: process.env.RADAR_VAULT,
    RADAR_KEYCHAIN: process.env.RADAR_KEYCHAIN,
    RADAR_LOGIN_KEYCHAIN: process.env.RADAR_LOGIN_KEYCHAIN,
  };
  try {
    sec("unlock-keychain", "-p", "login-test", login);
    Object.assign(process.env, { RADAR_VAULT: "keychain", RADAR_KEYCHAIN: kc, RADAR_LOGIN_KEYCHAIN: login });
    // A prompt would block `security` until run()'s timeout, and the write would throw.
    for (const v of ["access-token-one-1234", "access-token-two-5678", "access-token-three-9012"]) {
      assert.equal(setSecret(w, "radar", "MCP_X_ACCESS", v).source, "keychain");
      assert.equal(readSecret(w, "MCP_X_ACCESS").value, v);
    }
    // An OAuth access token (a JWT carrying its claims) can run past the line security -i reads whole: it's kept in
    // parts, read back whole, replaced by a shorter value without leaving parts behind, and deleted with them.
    const bundle = `eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.${"eyJzdWIiOiJ1c2VyIn0".repeat(400)}.${"Sig_-0".repeat(200)}`;
    setSecret(w, "radar", "MCP_X_TOKENS", bundle);
    assert.equal(readSecret(w, "MCP_X_TOKENS").value, bundle);
    const parts = () => (sec("dump-keychain", kc).match(/"acct"<blob>="MCP_X_TOKENS#/g) ?? []).length;
    assert.equal(parts(), splitValue(bundle).length);
    setSecret(w, "radar", "MCP_X_TOKENS", `${bundle}-refreshed`);
    assert.equal(readSecret(w, "MCP_X_TOKENS").value, `${bundle}-refreshed`);
    assert.equal(parts(), splitValue(`${bundle}-refreshed`).length, "the old value's parts are gone");
    setSecret(w, "radar", "MCP_X_TOKENS", "short-token-12345");
    assert.equal(readSecret(w, "MCP_X_TOKENS").value, "short-token-12345");
    assert.equal(parts(), 0);
    setSecret(w, "radar", "MCP_X_TOKENS", bundle);
    deleteSecret(w, "radar", "MCP_X_TOKENS");
    assert.equal(parts(), 0, "deleting it deletes its parts");
    const pw = sec("find-generic-password", "-s", `radar-keychain:${w.home.root}`, "-a", "radar", "-w", login).trim();
    assert.ok(pw.length >= 32, "its password is in the login keychain");
    assert.ok(
      !readdirSync(w.home.root).some(
        (f) => statSync(join(w.home.root, f)).isFile() && readFileSync(join(w.home.root, f), "utf8").includes(pw),
      ),
      "and nowhere in the home",
    );
    // Locked (a reboot, a logout, "lock all"), it's unlocked again with the password from the login keychain.
    sec("lock-keychain", kc);
    rmSync(keychainSessionFile(w.home));
    assert.equal(readSecret(w, "MCP_X_ACCESS").value, "access-token-three-9012");
    // One in the database but not in Radar's keychain is never looked for in the login keychain: it names the command.
    sec("delete-generic-password", "-s", `radar:${w.home.root}`, "-a", "MCP_X_ACCESS", kc);
    assert.match(readSecret(w, "MCP_X_ACCESS").why ?? "", /isn.t in Radar.s keychain: .*radar secret move/);
  } finally {
    for (const [k, v] of Object.entries(env))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    for (const k of [kc, login]) if (existsSync(k)) sec("delete-keychain", k);
  }
});
