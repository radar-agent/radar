// What agents read GitHub with. `gh` keeps your login in the keychain, so without this any program an agent starts
// (a test script, `node -e`) can spawn `gh api -X POST …` as you, out of the policy engine's sight: it reads shell
// commands, not what a script does. With a read-only token in the vault (`agentGithubToken`, a fine-grained token),
// an agent's `gh` uses it (GH_TOKEN wins over the keychain), and so does git over HTTPS to github.com (the helpers
// before it are cleared for that host). Radar's own writes (`radar pr …`, pushes, the PR follower) run in Radar's
// process with your login, never the agent's, and so does any `radar` command an agent runs (dropAgentGithub).
// This guards against accidents, not intent: a process running as you can still reach your keychain login.

import type { Db } from "../../data/db.ts";
import type { Config } from "../../lib/config.ts";
import type { Home } from "../../lib/home.ts";
import { readSecret } from "../../secrets/vault.ts";

const HOST = "credential.https://github.com.helper";
/** Marks an environment Radar gave an agent the read-only token in, so a `radar` command run from it knows. */
export const AGENT_GITHUB = "RADAR_AGENT_GITHUB";
const GIVEN = [
  "GH_TOKEN",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_KEY_0",
  "GIT_CONFIG_VALUE_0",
  "GIT_CONFIG_KEY_1",
  "GIT_CONFIG_VALUE_1",
  "GIT_TERMINAL_PROMPT",
  AGENT_GITHUB,
];

/** A `radar` command an agent runs (`radar pr close`, `radar pr reply`) acts with the person's login, as Radar always
 *  does: the read-only token is for what the agent runs itself. Called first thing in every `radar` command. */
export function dropAgentGithub(env: NodeJS.ProcessEnv = process.env): void {
  if (env[AGENT_GITHUB] !== "1") return;
  for (const k of GIVEN) delete env[k];
}

/** The environment that gives an agent the read-only token, or nothing when none is set. */
export function githubReadEnv(c: { home: Home; db: Db; cfg: Pick<Config, "agentGithubToken"> }): Record<string, string> {
  const name = c.cfg.agentGithubToken;
  if (!name) return {};
  const v = readSecret(c, name, { touch: true });
  if (!v.value) return {};
  return {
    GH_TOKEN: v.value,
    // An empty helper resets the list git collected (the keychain's, your config's); then gh answers with GH_TOKEN.
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: HOST,
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: HOST,
    GIT_CONFIG_VALUE_1: "!gh auth git-credential",
    GIT_TERMINAL_PROMPT: "0",
    [AGENT_GITHUB]: "1",
  };
}

/** What a worker is told when it reads GitHub with the read-only token: what the token can't read, and the way round. */
export const READ_TOKEN_NOTE =
  "`gh` reads GitHub with a read-only token: it can't change anything, and it can't read check runs (`gh pr checks` fails). For a PR's checks use `radar pr show`; for Actions, `gh run list --commit <sha>` then `gh run view <id> --log-failed`.";

/** Why agents can write to GitHub, for `radar doctor`, or null when they read with a read-only token. */
export function githubReadProblem(c: { home: Home; db: Db; cfg: Pick<Config, "agentGithubToken"> }): string | null {
  const name = c.cfg.agentGithubToken;
  if (!name)
    return "agents get no read-only GitHub token (agentGithubToken is empty), so gh in their shell runs with your login, which can write";
  const v = readSecret(c, name, { touch: false });
  if (!v.value)
    return `agents' gh runs with your login, which can write: ${v.why ?? `${name} has no value`}. Make a fine-grained token with read-only permissions, then radar secret set ${name}`;
  return null;
}
