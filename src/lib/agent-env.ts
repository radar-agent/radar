// The environment every agent starts with. Not a copy of yours: your shell may export tokens (GH_TOKEN,
// OPENAI_API_KEY, a Slack key from an old .env), and an agent's environment is one `printenv` away from its
// transcript. So agents start from an allowlist: what tools need to run (paths, locale, terminal, toolchains), Radar's
// own variables, and whatever you add by name in config (agentEnvPass). Credentials the agent needs to do its job go
// through Radar (`radar pr`, `radar deps`, services), which reads them from the vault when it acts. The one token an
// agent holds is a read-only GitHub token, when you've stored one (src/forge/github/read-token.ts).
//
// The harness's own login is the one exception: each harness must reach its model provider, so its adapter names the
// variables it reads (src/harness/registry.ts). Claude Code is told to scrub its credentials from everything it starts
// (Bash, hooks, MCP servers): CLAUDE_CODE_SUBPROCESS_ENV_SCRUB. Codex is told to leave keys out of its shell's
// environment (shell_environment_policy). pi has no such switch, so a provider key in your environment does reach a pi
// agent's shell; pi's own login file (`pi /login`) avoids that.

const PASS =
  /^(PATH|HOME|USER|LOGNAME|SHELL|SHLVL|PWD|TERM|TERM_PROGRAM|TERM_PROGRAM_VERSION|COLORTERM|COLUMNS|LINES|LANG|LANGUAGE|LC_[A-Z]+|TZ|TMPDIR|EDITOR|VISUAL|PAGER|LESS|NO_COLOR|FORCE_COLOR|CI|SSH_AUTH_SOCK|__CF_USER_TEXT_ENCODING|XDG_[A-Z_]+|HERDR_[A-Z_]+|RADAR_[A-Z_]+|NVM_DIR|NVM_BIN|NVM_INC|PNPM_HOME|VOLTA_HOME|BUN_INSTALL|COREPACK_HOME|DENO_INSTALL|GOPATH|GOROOT|CARGO_HOME|RUSTUP_HOME|JAVA_HOME|PYENV_ROOT|VIRTUAL_ENV|CONDA_PREFIX|HOMEBREW_PREFIX|HOMEBREW_CELLAR|HOMEBREW_REPOSITORY|MANPATH|INFOPATH|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|http_proxy|https_proxy|no_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|GIT_SSH_COMMAND)$/;
/** Never passed, whatever matches: the web UI's session token (RADAR_UI_TOKEN, for developing the UI) is the person's
 *  authority, not Radar's plumbing. */
const WITHHELD = new Set(["RADAR_UI_TOKEN"]);

/** What a harness needs in its environment, declared by its adapter (src/harness/harness.ts): the variables its own
 *  login and model choice read (`auth`), and any it sets for itself (`set`: Claude Code's credential scrub). */
export type AgentEnvSpec = { auth: RegExp; set?: Record<string, string> };

/** The environment for an agent run by a harness (its adapter's `env`; "custom" for a command Radar doesn't know): the
 *  allowlist, its login, your additions, then Radar's extras. */
export function agentEnv(
  harness: AgentEnvSpec | "custom",
  extra: Record<string, string | undefined> = {},
  o: { pass?: string[]; from?: NodeJS.ProcessEnv } = {},
): Record<string, string> {
  const from = o.from ?? process.env;
  const pass = new Set(o.pass ?? []);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(from)) {
    if (v === undefined) continue;
    if (WITHHELD.has(k)) continue;
    if (PASS.test(k) || pass.has(k) || (harness !== "custom" && harness.auth.test(k))) out[k] = v;
  }
  if (harness !== "custom") Object.assign(out, harness.set ?? {});
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) out[k] = v;
  return out;
}

/** Names in your environment an agent won't get, for `radar doctor` (names only). */
export function withheld(harness: AgentEnvSpec, o: { pass?: string[]; from?: NodeJS.ProcessEnv } = {}): string[] {
  const kept = agentEnv(harness, {}, o);
  return Object.keys(o.from ?? process.env)
    .filter((k) => !(k in kept) && /KEY|TOKEN|SECRET|PASSWORD|PASS\b|CREDENTIAL|AUTH|COOKIE/i.test(k))
    .sort();
}
