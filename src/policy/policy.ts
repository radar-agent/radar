// The policy engine: the one place that decides whether an agent's tool call may run. Every harness asks it through
// `radar hook pre-tool` (Claude Code and Codex via their hooks, pi via its extension), so the rules are code, in one
// place, whatever runs the agent. Deterministic: no model is asked.
//
// What it guards:
//   - the checkout pool's invariants: no `git worktree add`, no `git clone`, no recursive deletes outside the checkout
//   - outbound actions: no `git push`, PR/issue creation or data-sending HTTP calls (Radar pushes on hand-back per the
//     repo's push policy; anything else outward needs a person)
//   - Radar itself: no writes to the app, to config, the database, roles, prompts or skills; no changing Radar's
//     settings through its own CLI, except by a role that `configures: [settings]` (the lead, acting for the person)
//   - secrets: no reading or writing .env files, Radar's vault, or the files and commands other tools keep
//     credentials in (gh, git, npm, the keychain, 1Password, cloud CLIs); no dumping the environment
//   - roles: a role uses only its tools; a read-only role runs only commands that change nothing

import { homedir, tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import type { Tool } from "../harness/harness.ts";
import { RADAR_TOOL } from "../harness/kit.ts";
import { adapter } from "../harness/registry.ts";
import type { Home } from "../lib/home.ts";
import { APP_ROOT } from "../lib/home.ts";
import type { Role } from "../roles/roles.ts";
import {
  canon,
  gitArgs,
  gitConfigWrites,
  globCouldName,
  netProblem,
  normalizeCommand,
  segments,
  touches,
  within,
  withoutText,
  words,
} from "./shell.ts";

export type Call = { tool: Tool | "other"; name: string; input: Record<string, unknown>; cwd: string };
export type Decision = { allow: true } | { allow: false; reason: string };

/** A harness's tool call in Radar's terms: one call, or several when it touches several files at once (a Codex
 *  patch). Its adapter reads the harness's payload (src/harness/registry.ts). */
export function normalizeAll(harness: string, payload: Record<string, unknown>): Call[] {
  const cwd = String(payload.cwd ?? process.cwd());
  return adapter(harness)
    .hook.calls(payload)
    .map(({ name, input }) => ({ tool: RADAR_TOOL[name.toLowerCase()] ?? "other", name: name || "?", input, cwd }));
}
/** The first of a payload's calls. */
export const normalize = (harness: string, payload: Record<string, unknown>): Call => normalizeAll(harness, payload)[0] as Call;

/** The checkout (`<pool>/<repo>/slot-<n>`) a path is in, or null. The agent's working directory follows its `cd`s into
 *  subfolders, so "its own checkout" is the checkout its working directory is in, not the directory itself. */
const checkoutOf = (p: string, pool: string): string | null => {
  const [cp, cpool] = [canon(p), canon(pool)];
  if (!within(cp, cpool)) return null;
  const [repo, slot] = relative(cpool, cp).split(sep);
  return repo && slot ? join(cpool, repo, slot) : null;
};

const isEnvFile = (p: string) => /(^|\/)\.env(\.[^/]*)?$/.test(p) && !/\.(example|sample|template)$/.test(p);

/** Commands a read-only role may run (first word, or first two for git/radar). */
const READ_ONLY = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "rg",
  "grep",
  "find",
  "fd",
  "tree",
  "pwd",
  "echo",
  "printf",
  "jq",
  "sort",
  "uniq",
  "cut",
  "awk",
  "diff",
  "file",
  "stat",
  "du",
  "date",
  "which",
  "sed -n",
  "git log",
  "git show",
  "git diff",
  "git status",
  "git blame",
  "git branch",
  "git rev-parse",
  "git ls-files",
  "git grep",
  "radar get",
  "radar search",
  "radar show",
  "radar trace",
  "radar ready",
  "radar list",
  "radar schema",
  "radar context",
  "radar now",
  "radar events",
  "radar pr show",
  "radar pr list",
  "radar peek",
  "radar models brief",
  "radar models list",
  // Reporting back changes Radar's records, not files: every worker needs these, read-only or not.
  "radar note",
  "radar done",
  "radar handoff",
  "radar ask",
  "radar new",
  "radar rule",
]);

type Rule = { test: RegExp; reason: string };

/** Where tools keep credentials in your home directory. Agents never read these, by any tool. */
const CREDENTIAL_FILES = [
  ".netrc",
  ".git-credentials",
  ".npmrc",
  ".config/gh/hosts.yml",
  ".aws/credentials",
  ".docker/config.json",
  ".pi/agent/auth.json",
  ".codex/auth.json",
  ".claude/.credentials.json",
  ".config/gcloud/application_default_credentials.json",
  ".kube/config",
  ".config/gcloud/credentials.db",
  ".config/gcloud/access_tokens.db",
  ".azure/msal_token_cache.json",
];
/** Folders under your home whose files are secrets (keys), except the public ones named. */
const SECRET_DIRS: [string, RegExp][] = [
  [".ssh", /\.pub$|^known_hosts|^config$|^authorized_keys$|^allowed_signers$/],
  [".gnupg", /^$/],
];
/** Folders that hold credentials: named on their own (to archive or copy whole), they're refused like the files. */
const SECRET_FOLDERS = [".ssh", ".gnupg", ".aws", ".config/gh", ".docker", ".kube", ".config/gcloud", ".azure"];
const SSH_KEYS = ["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa", "id_ed25519_sk", "id_ecdsa_sk"];

/** Radar's own credentials, in its home: the vault, the web UI's session token (whoever holds it is the person, to
 *  every page and to Radar's tab), a worker machine's token for its hub, and the hub's TLS key. */
const HOME_SECRETS = ["vault.env", "ui-token", "node.json", "hub/key.pem"];
const homeSecrets = (home: Home) => HOME_SECRETS.map((f) => join(home.root, f));
/** Whether an absolute path is a credential: a tool's credential file in your home, a private key, Radar's own. */
const SECRET_NAMES = new Set(
  [...CREDENTIAL_FILES, ...SECRET_DIRS.map(([d]) => d), ...HOME_SECRETS].map((f) => f.split("/").pop() as string).concat(".ssh", ".gnupg"),
);
/** `quick`: for the many words of a shell command, skip the disk unless the path names a credential's file or folder
 *  (a symlink under another name is followed only for the Read, Write and Edit tools, which name one path each). */
function secretFile(p: string, home: Home, quick = false): boolean {
  if (quick) {
    const names = p.split(sep).map((x) => x.toLowerCase());
    if (!names.some((n) => [...SECRET_NAMES].some((s) => s.toLowerCase() === n))) return false;
  }
  const cp = canon(p);
  if (homeSecrets(home).some((f) => canon(f) === cp)) return true;
  const rel = relative(canon(homedir()), cp);
  if (rel.startsWith("..")) return false;
  if (CREDENTIAL_FILES.some((f) => canon(join(homedir(), f)) === cp)) return true;
  return SECRET_DIRS.some(
    ([dir, open]) =>
      rel.startsWith(`${canon(join(homedir(), dir)).slice(canon(homedir()).length + 1)}${sep}`) && !open.test(rel.split(sep).at(-1) ?? ""),
  );
}
/** Whether a path with wildcards could name a credential (`cat ~/.net?c`, `cat ~/.ssh/*`). */
function secretGlob(p: string, home: Home): boolean {
  const all = [...CREDENTIAL_FILES, ...SSH_KEYS.map((k) => `.ssh/${k}`)].map((f) => join(homedir(), f)).concat(homeSecrets(home));
  return all.some((f) => globCouldName(p, f, true));
}

const HOME_PREFIX = String.raw`(?:~|\$HOME|\$\{HOME\}|/Users/[^/\s'"]+|/home/[^/\s'"]+)/`;
const CREDENTIAL_FILE_RE = new RegExp(`${HOME_PREFIX}(?:${CREDENTIAL_FILES.map((f) => f.replace(/[.]/g, "\\.")).join("|")})(?![\\w.])`);
const SECRETS_REASON =
  "credentials stay out of the conversation: Radar uses them for you (radar pr, radar deps, services); if you need access to something, ask the person";

/** `git` and any of its own options before the subcommand: `git -C dir`, `git -c a=b`, `git --no-pager`. */
const GIT = String.raw`\bgit(?:\s+(?:-C\s+\S+|-c\s+\S+|--[\w-]+(?:=\S+)?|-[a-zA-Z]+))*\s+`;
const git = (rest: string) => new RegExp(`${GIT}${rest}`);

/** A whole shell segment that prints the environment (and with it any token in it). */
const ENV_DUMP =
  /^(printenv\b.*|env(\s+-[0iv]+)*|export(\s+-p)?|declare\s+-[a-zA-Z]*[xp][a-zA-Z]*|typeset\s+-[a-zA-Z]*x[a-zA-Z]*|set|compgen\s+-e)$/;
const BASH_DENY: Rule[] = [
  { test: git(String.raw`worktree\s+add\b`), reason: "Radar's checkout pool owns checkouts: work in this one (no `git worktree add`)" },
  {
    test: git(String.raw`clone\b`),
    reason: "Radar's checkout pool owns checkouts: no `git clone` (ask the lead if you need another repo)",
  },
  // A worker's commits go on its own branch, in its own checkout. Pointing git at another repository or work tree, or
  // writing refs and commits by hand, gets around that: a worker whose commit failed once wrote straight onto main
  // through the clone's .git (GIT_DIR=…, commit-tree, update-ref).
  {
    test: /(^|[\s;&|(])(GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_COMMON_DIR|GIT_OBJECT_DIRECTORY)=|\bgit\s+(-\S+\s+)*--(git-dir|work-tree)\b/,
    reason:
      "work in your own checkout with plain git: no pointing git at another repository or work tree (GIT_DIR, --git-dir, --work-tree). If a commit fails, say why in your handoff",
  },
  {
    test: git(String.raw`(update-ref|commit-tree|symbolic-ref|replace)\b`),
    reason: "commit with `git commit` on your branch: no writing refs or commits by hand (update-ref, commit-tree, symbolic-ref, replace)",
  },
  { test: git(String.raw`push\b`), reason: "Radar pushes branches itself on hand-back, per the repo's push policy: no `git push`" },
  { test: /\bgit\b[^;&|\n]*\s-c\s*alias\./i, reason: "a git alias set on the command line hides what runs: run the git command itself" },
  {
    test: /\b(cat|less|more|head|tail|source|\.)\s+[^|;&]*\.env(\s|$|[^.\w])/,
    reason: "no reading .env files: secrets stay out of the conversation",
  },
  {
    test: /\bmcp-(auth|run)\b/,
    reason: "that's how an agent's MCP connection gets its credential; agents use the server's tools, never its credential",
  },
  {
    test: /\bradar\s+secrets?\b|\bvault\.env\b/,
    reason: "Radar's vault is the person's: agents never read or change secrets (ask them to run radar secret …)",
  },
  {
    test: /\bgh\s+auth\s+(token\b|status\b.*(--show-token|\s-t\b))|\bgit\s+credential(-[\w-]+)?\s+(fill|get)\b|\bsecurity\s+(find-(generic|internet)-password|dump-keychain|export)\b|\bop\s+(read|inject|run|item\s+get|document\s+get)\b|\b(aws\s+configure\s+export-credentials|gcloud\s+auth\s+(print-access-token|print-identity-token|application-default\s+print-access-token))\b/,
    reason: SECRETS_REASON,
  },
  { test: CREDENTIAL_FILE_RE, reason: SECRETS_REASON },
  {
    test: /\/proc\/[^\s/]+\/environ\b|\bps\s+(-\w*E\w*|[a-zA-Z]*e[a-zA-Z]*)(\s|$)/,
    reason: `no reading processes' environments: ${SECRETS_REASON}`,
  },
  {
    test: /\bradar\s+delete\s+(config|repo|repos)\b|\bradar\s+repo\s+remove\b|\bradar\s+(trash|pool\s+shrink)\b|\bradar\s+registry\s+(add|remove)\b|\bradar\s+mcp\s+(add|remove)\b|\bradar\s+forges?\s+(add|remove|hook)\b|\bradar\s+connect\b/,
    reason:
      "removing repos or checkouts, and connecting tools, registries, servers and webhooks (which take credentials), are the person's",
  },
  // A broken invariant is Radar's own bug, and acknowledging one takes it off the person's Home page: an agent (the lead
  // included) that could would be hiding its own mistakes from the one who has to see them. Flags may sit between the
  // words (`radar --json eval -- ack`) and still run it; the code refuses an agent's actor too (src/evals/acks.ts).
  {
    test: /\bradar(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+eval(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+ack\b/,
    reason:
      "acknowledging a broken invariant is the person's: an agent never takes one off their view. Tell them what broke (they acknowledge it on Home or with radar eval ack)",
  },
  {
    test: /(^|[\s;&|(])(RADAR_TICKET|RADAR_ROLE|RADAR_EPOCH|RADAR_HOME)=/,
    reason: "an agent can't change which ticket, role or home it runs as",
  },
  // Dropping them makes a command run as the person (src/cli/context.ts: actorOf), so it's refused like setting them.
  {
    test: /\benv\b[^;&|\n]*\s(?:-u\s*|--unset[=\s]\s*)RADAR_|\benv\s+(?:-\w*i\w*|--ignore-environment)(?:\s|$)|\bunset\b[^;&|\n]*\bRADAR_|\bexport\s+-n\s+RADAR_/,
    reason: "an agent can't change which ticket, role or home it runs as",
  },
  // Code run inline that prints the whole environment (a grep for `process.env` in the code is fine).
  {
    test: /\b(node|bun|deno)\b[^;&|\n]*\s(-e|-p|--eval|--print)\b[^\n]*\bprocess\.env\b(?![.[])|\bpython[\d.]*\b[^;&|\n]*\s-c\b[^\n]*\bos\.environ\b(?![.[])|\b(ruby|perl)\b[^;&|\n]*\s-e\b[^\n]*\bENV\b(?![.[{])/,
    reason: `no printing the environment: ${SECRETS_REASON}`,
  },
  {
    test: /\bgh\s+(pr\s+checks\b.*--watch|run\s+watch\b)|\bwatch\s+(-n\s*\d+\s+)?gh\b|while\s+.*\bgh\s+(pr|api|run)\b/,
    reason: "don't poll GitHub: Radar reads every PR once a minute for everyone (radar pr show has the latest)",
  },
  {
    test: /\brm\s+(-\w*r\w*f?|-\w*f\w*r\w*)\b[^;&|]*(\s\/(\s|$)|\s~|\$HOME|\s\.\.(\/|\s|$)|node_modules)/,
    reason: "recursive deletes outside your checkout, or of node_modules, aren't allowed: dependencies are shared with the next ticket",
  },
];

// GitHub through `gh`: reads only. A list of writes to refuse always missed one (a worker's `gh api graphql` mutation
// moved refs on the real repo: gh sends any call with fields as a POST, and every GraphQL call is one), so this is the
// other way round: the subcommands that only read, and `gh api` only when it reads.
const GH_READS = new Set([
  "pr view",
  "pr list",
  "pr diff",
  "pr checks",
  "pr status",
  "issue view",
  "issue list",
  "issue status",
  "run view",
  "run list",
  "run download",
  "workflow view",
  "workflow list",
  "repo view",
  "release view",
  "release list",
  "release download",
  "label list",
  "ruleset view",
  "ruleset list",
  "ruleset check",
  "gist view",
  "gist list",
  "cache list",
  "variable list",
  "search",
  "status",
  "auth status",
  "help",
  "version",
  "--version",
  "--help",
]);
const GH_WRITE =
  "GitHub writes go through Radar: radar pr create opens your ticket's PR, radar pr push-fast-forward updates it, and radar pr reply|resolve|comment act on it (per the person's prPowers). gh may only read: view, list, diff, checks, and `gh api` reads (a GET, or a GraphQL query that isn't a mutation). Anything else, describe in your handoff";
/** Flags of `gh api` that take a value. */
const GH_API_VALUE = new Set([
  "-X",
  "--method",
  "-f",
  "--raw-field",
  "-F",
  "--field",
  "-H",
  "--header",
  "--input",
  "-q",
  "--jq",
  "-t",
  "--template",
  "--hostname",
  "--cache",
  "-p",
  "--preview",
]);

/** Why a `gh api` call (its arguments after `api`) isn't a read, or null. */
function ghApiProblem(args: string[]): string | null {
  let endpoint: string | null = null;
  let method: string | null = null;
  const fields: string[] = [];
  let input = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const eq = /^(--[\w-]+)=(.*)$/.exec(a);
    const [flag, value] = eq
      ? [eq[1] as string, eq[2] as string]
      : GH_API_VALUE.has(a)
        ? [a, args[++i] ?? ""]
        : /^-[XfFH]./.test(a)
          ? [a.slice(0, 2), a.slice(2)]
          : [a, null];
    if (value === null) {
      if (!a.startsWith("-") && endpoint === null) endpoint = a;
      continue;
    }
    if (flag === "-X" || flag === "--method") method = value.toUpperCase();
    else if (flag === "-f" || flag === "--raw-field" || flag === "-F" || flag === "--field") fields.push(value);
    else if (flag === "--input") input = true;
  }
  if (endpoint === "graphql" || endpoint === "/graphql") {
    if (input || fields.some((f) => /^[\w-]+=@/.test(f)))
      return `a GraphQL query read from a file can't be checked: put the query inline (reads only). ${GH_WRITE}`;
    if (fields.some((f) => /\bmutation\b/i.test(f))) return `that's a GraphQL mutation: it changes GitHub. ${GH_WRITE}`;
    return null;
  }
  if (method && method !== "GET" && method !== "HEAD") return `\`gh api -X ${method}\` changes GitHub. ${GH_WRITE}`;
  if (!method && (fields.length || input))
    return `\`gh api\` with fields or --input sends a POST (add -X GET if you meant query parameters). ${GH_WRITE}`;
  return null;
}

/** Why a shell command's use of `gh` isn't a read, or null. Every place gh runs is found: after `&&` or `|`, inside
 *  `$(…)` or backticks, behind env assignments and wrappers; gh inside another shell's string (bash -c, eval) can't
 *  be read, so it's refused. */
export function ghProblem(cmd: string): string | null {
  // Command substitutions and subshells become their own segments.
  let flat = "";
  let quote: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i] as string;
    if (quote === "'") {
      if (ch === "'") quote = null;
      flat += ch;
      continue;
    }
    if (ch === "'" && !quote) {
      quote = "'";
      flat += ch;
      continue;
    }
    if (ch === '"') {
      quote = quote === '"' ? null : '"';
      flat += ch;
      continue;
    }
    if (ch === "$" && cmd[i + 1] === "(") {
      flat += "\n";
      i++;
      continue;
    }
    if (ch === "`" || (!quote && (ch === "(" || ch === ")"))) {
      flat += "\n";
      continue;
    }
    flat += ch;
  }
  for (const seg of segments(flat)) {
    const w = words(seg);
    while (w.length) {
      const first = w[0] as string;
      if (
        /^[A-Za-z_][A-Za-z0-9_]*=/.test(first) ||
        ["sudo", "time", "env", "nice", "exec", "command", "xargs", "nohup"].includes(first) ||
        /^-/.test(first)
      )
        w.shift();
      else if (first === "timeout") w.splice(0, /^\d/.test(w[1] ?? "") ? 2 : 1);
      else break;
    }
    const prog = (w[0] ?? "").replace(/^.*\//, "");
    if (["bash", "sh", "zsh", "dash", "eval"].includes(prog) && /(^|[^\w-])gh\s/.test(w.slice(1).join(" ")))
      return `run gh directly, not inside ${prog}'s string, so Radar can see what it does. ${GH_WRITE}`;
    if (prog !== "gh") continue;
    const args = w
      .slice(1)
      .filter((a, i, all) => !(a === "-R" || a === "--repo" || /^--repo=/.test(a) || all[i - 1] === "-R" || all[i - 1] === "--repo"));
    const [sub = "", sub2 = ""] = args;
    if (sub === "api") {
      const p = ghApiProblem(args.slice(1));
      if (p) return p;
      continue;
    }
    if (`${sub} ${sub2}` === "run download" || `${sub} ${sub2}` === "release download") {
      // A read on GitHub, but it writes files: only into the checkout.
      const dirs = args.flatMap((a, i) =>
        /^(-D|--dir|-O|--output)$/.test(args[i - 1] ?? "")
          ? [a]
          : /^(--dir|--output)=/.test(a)
            ? [a.replace(/^[^=]*=/, "")]
            : /^-[DO]./.test(a)
              ? [a.slice(2)]
              : [],
      );
      const outside = dirs.find((d) => /^[/~]|^\$|(^|\/)\.\.(\/|$)/.test(d));
      if (outside) return `\`gh ${sub} ${sub2}\` writes files: download into your checkout (a relative path), not ${outside}`;
      continue;
    }
    if (GH_READS.has(`${sub} ${sub2}`) || GH_READS.has(sub)) continue;
    return `\`gh ${[sub, sub2].filter(Boolean).join(" ")}\` isn't a read. ${GH_WRITE}`;
  }
  return null;
}

/** Commands that change Radar's settings: the config, a repo's, a service's, a workstream. */
const SETTINGS_CMD =
  /\bradar\s+patch\s+(config|repos?|streams?)\b|\bradar\s+(create|delete)\s+streams?\b|\bradar\s+repo\s+set\b|\bradar\s+services?\s+set\b|\bradar\s+streams?\s+(new|create|set|rm|remove|hold|resume)\b|\bradar\s+roles?\s+(new|create|set|rm|remove|reset|restore)\b/;
/** What stays the person's even for the lead: what a role may do (its tools, read-only), anything that runs a command on a machine (checkout steps, the install,
 *  a stdio MCP server, a registry's token command), points Radar at other code (a clone's path), or hands agents
 *  credentials or the environment (registries, git hosts, passed variables). A prompt-injected brief must never reach
 *  these. Marked `personOnly` in the settings catalog. And how far agents may act on their own: autonomy's ceiling
 *  (a stream's autonomy_max, config autonomyMax) and pins (docs/plans/driving.md). The lead sets a stream's level, at or
 *  below the ceiling; if it could raise the ceiling, the ceiling would bound nothing. (setAutonomy refuses the same to
 *  any agent in code, whatever the command looks like.) */
const PERSON_ONLY_CMD =
  /\bradar\s+roles?\s+(new|create|set)\b[^\n]*--(tools|read-only)\b|\bradar\s+repo\s+(step|services)\b|\bradar\s+machines?\s+set\b|\bradar\s+patch\s+machines?\b[^\n]*--repos\b|\bradar\s+(patch\s+repos?|repo\s+set)\b[^\n]*--(steps|install|path|lockfiles)\b|\bradar\s+patch\s+config\b[^\n]*--(registries|mcpServers|forges|agentEnvPass|agentGithubToken|hubUrl|hubPort|uiPort|hookPort|autonomyMax|autonomyPinned)\b|\bradar\s+(streams?\s+(new|create|set)|(patch|create)\s+streams?)\b[^\n]*--(autonomy[-_]max|pin|unpin|pinned)\b/;

/** Git commands that change history, the index's commits or which branch is checked out. */
const GIT_CHANGES = git(
  String.raw`(commit|merge|rebase|cherry-pick|revert|am|pull|reset|stash|tag|switch|update-ref|notes|checkout\s+(-[bB]\b|--orphan|[^-\s][^\s]*\s*$)|branch\s+(-[dDmMcCf]\b|--(delete|move|copy|force)\b))`,
);

/** An AI attribution line in a commit or PR command: a Co-Authored-By naming an AI, or a "Generated with" line. */
export const AI_ATTRIBUTION =
  /co-authored-by:[^\n"']*(claude|anthropic|openai|codex|copilot|gpt|gemini|cursor|\bpi\b|noreply@(anthropic|openai))|generated (with|by) \[?(claude|codex|pi|cursor|copilot|chatgpt)/i;

export type PolicyOpts = { attribution?: boolean };

/** Your own setup in your home: what your shell, ssh, git, launchd and the agent tools run or trust. No agent changes
 *  these: one line in .zshrc or a LaunchAgent runs on its own later, outside every guardrail. */
const PERSONAL = [
  ".zshrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
  ".zlogout",
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".bash_logout",
  ".profile",
  ".config/fish",
  ".ssh",
  ".gnupg",
  ".gitconfig",
  ".config/git",
  "Library/LaunchAgents",
  "Library/LaunchDaemons",
  ".config/autostart",
  ".config/systemd",
  ".claude",
  ".claude.json",
  ".codex",
  ".pi",
  ".config/gh",
  ".aws",
  ".docker",
  ".kube",
  ".npmrc",
  ".netrc",
  ".git-credentials",
  ".local/bin",
  ".radar",
];
/** Where any agent may write scratch files. */
const TEMP = () => [
  "/tmp",
  "/private/tmp",
  "/var/folders",
  "/private/var/folders",
  tmpdir(),
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
  "/dev/fd",
  "/dev/tty",
];

/** Why an agent working in `cwd` may not write (or delete) `raw`, or null. The same rules for the Write and Edit tools
 *  and for what a shell command writes. A worker in a checkout writes in that checkout, Radar's documents and context,
 *  and temp dirs; no agent writes Radar's code, the rest of Radar's home, your own setup, or a repository's .git. */
function writeProblem(raw: string, cwd: string, home: Home): string | null {
  const p = canon(raw);
  const own = checkoutOf(cwd, home.pool);
  if (within(p, canon(APP_ROOT)) && !within(canon(cwd), canon(APP_ROOT)))
    return "Radar's own code and defaults aren't changed by its agents";
  if (within(p, canon(home.root))) {
    const ok = [home.documents, home.context].some((d) => within(p, canon(d))) || (own !== null && within(p, own));
    return ok ? null : "in Radar's home, agents write only documents/, context/ and their own checkout";
  }
  const mine = PERSONAL.find((f) => within(p, canon(join(homedir(), f))));
  if (mine) return `~/${mine} is your own setup (your shell's, ssh's, git's, launchd's or an agent tool's): agents don't change it`;
  if (/(^|[/\\])\.git([/\\]|$)/.test(p) && !(own && within(p, own)))
    return "a repository's .git (its config and hooks run code for everyone who uses it) changes only through git commands in your own checkout";
  if (TEMP().some((d) => within(p, canon(d)))) return null;
  if (own && !within(p, own)) return "work in your own checkout: write files there, or in a temp dir";
  return null;
}

/** writeProblem for a path that may have wildcards: the folder before the first wildcard, and anything protected the
 *  wildcard could reach (`~/.rad?r/config.json`). */
function writeProblemGlob(raw: string, cwd: string, home: Home): string | null {
  const parts = raw.split(sep);
  const at = parts.findIndex((x) => /[*?[]/.test(x));
  if (at < 0) return writeProblem(raw, cwd, home);
  const literal = parts.slice(0, at).join(sep) || sep;
  const first = writeProblem(literal, cwd, home);
  if (first) return first;
  for (const t of [APP_ROOT, home.root, ...PERSONAL.map((f) => join(homedir(), f))])
    if (!within(canon(literal), canon(t)) && globCouldName(raw, t, false))
      return `a wildcard that could reach ${t}: name the files you mean`;
  return null;
}

export function decide(call: Call, role: Role, home: Home, o: PolicyOpts = {}): Decision {
  const deny = (reason: string): Decision => ({ allow: false, reason });
  // A harness that reads files through its shell (Codex has no separate read tool) may run read-only commands for a
  // role whose tools only read: the shell stands in for read, grep and find. Claude Code and pi never offer a shell to
  // such a role, so for them nothing changes.
  const shellReads =
    call.tool === "bash" &&
    !role.tools.includes("bash") &&
    role.tools.some((t) => t === "read" || t === "grep" || t === "find") &&
    !readOnlyProblem(role, String(call.input.command ?? ""));
  if (
    call.tool !== "other" &&
    role.tools.length &&
    !role.tools.includes(call.tool) &&
    !(call.tool === "read" && role.tools.includes("grep")) &&
    !shellReads
  )
    return deny(`the ${role.name} role doesn't use ${call.name}`);

  if (call.tool === "write" || call.tool === "edit" || call.tool === "read") {
    const raw = call.input.file_path ?? call.input.path ?? call.input.notebook_path;
    if (typeof raw === "string" && raw) {
      const p = resolve(call.cwd, raw);
      if (isEnvFile(p)) return deny("no reading or writing .env files");
      if (CREDENTIAL_FILE_RE.test(p) || secretFile(p, home)) return deny(SECRETS_REASON);
      if (call.tool !== "read") {
        if (role.readOnly) return deny(`the ${role.name} role is read-only`);
        const why = writeProblem(p, call.cwd, home);
        if (why) return deny(why);
      }
    }
  }

  // A service's MCP tools are granted per role (src/services: mcp.roles); today only the lead's.
  if (/^mcp__/.test(call.name) && role.name !== "lead")
    return deny(`the ${role.name} role doesn't use ${call.name.split("__")[1]}'s tools: the lead does, so ask it`);

  if (call.tool === "bash") {
    const raw = String(call.input.command ?? "");
    // The rules judge what runs, not text being written: a note or brief that mentions `git push` isn't a push.
    // What runs, however it's spelled (src/policy/shell.ts): `code` keeps quotes for reading words; `cmd` has none, for
    // the rules that match text.
    const { code, flat: cmd } = normalizeCommand(withoutText(raw));
    for (const r of BASH_DENY) if (r.test.test(cmd)) return deny(r.reason);
    const gh = ghProblem(code);
    if (gh) return deny(gh);
    for (const seg of segments(code)) {
      if (ENV_DUMP.test(seg)) return deny(`\`${seg}\` prints the environment: ${SECRETS_REASON}`);
      const net = netProblem(seg);
      if (net) return deny(`sending data to outside services needs a person (${net})`);
      const g = gitArgs(seg);
      if (g?.sub === "config" && gitConfigWrites(g.args))
        return deny(
          "git config changes what git runs (hooks, aliases, filters, its ssh command) for the person and for Radar: pass a setting for one command with `git -c key=value …`, or say what should change in your handoff",
        );
    }
    // What the command writes, deletes and names: the same places as the Write tool, and never a credential.
    const t = touches(code, call.cwd);
    for (const x of t.touches) {
      const why = writeProblemGlob(x.path, call.cwd, home);
      if (why) return deny(x.how === "delete" ? `no deleting there: ${why}` : why);
      // A read-only role runs any command a worker may (the allowlist that used to stand here is off on purpose, see
      // below), but what its shell writes is held to what its tools are: nothing, scratch in a temp dir aside.
      // (Radar's home, its checkouts included, is never scratch, even when it sits in a temp dir.)
      if (role.readOnly && (within(canon(x.path), canon(home.root)) || !TEMP().some((d) => within(canon(x.path), canon(d)))))
        return deny(
          `the ${role.name} role is read-only: its shell writes only to a temp dir (\`${x.path}\` isn't in one); say what should change in your handoff`,
        );
    }
    for (const n of t.named) {
      if (secretFile(n.path, home, true) || (/[*?[]/.test(n.path) && secretGlob(n.path, home))) return deny(SECRETS_REASON);
      if (
        !["ls", "stat", "test", "[", "cd", "pushd", "mkdir"].includes(n.prog) &&
        SECRET_FOLDERS.some((f) => canon(n.path) === canon(join(homedir(), f)))
      )
        return deny(SECRETS_REASON);
    }
    // Attribution is in the text itself (a commit message, a PR body), so this one reads all of it.
    if (!o.attribution && /\bgit\b[^\n]*\bcommit\b|\bgh\s+pr\b/.test(raw) && AI_ATTRIBUTION.test(raw))
      return deny(
        "no AI attribution in commits or PRs (Radar's attribution setting is off): drop the Co-Authored-By / Generated-with line and commit again",
      );
    // Radar's settings (src/settings/catalog.ts): the lead changes them when the person's ask calls for it, in the
    // person's own session; no other agent does.
    if (PERSON_ONLY_CMD.test(cmd))
      return deny(
        "that setting runs commands on the machine, hands agents credentials or its network, says what a role may do (its tools), or bounds how far agents act on their own (autonomy's ceiling and pins), so only the person changes it (the Settings, Repos, Roles or Workstreams page): tell them what to set",
      );
    if (SETTINGS_CMD.test(cmd) && !role.configures.includes("settings"))
      return deny("Radar's settings, repos and workstreams are changed by the person or the lead: hand back, and say what should change");
    if (/\bradar\s+identity\s+set\b/.test(cmd) && !role.configures.includes("identity"))
      return deny("Radar's identity changes only in a conversation with the person (the lead or the interviewer), after they confirm it");
    if (/\bradar\s+resume\b/.test(cmd) && role.name !== "lead")
      return deny("ending a hold on starting workers is the lead's or the person's");
    if (/\bradar\s+tell\b/.test(cmd) && role.name !== "lead")
      return deny("messages to running workers are the lead's or the person's: put it in your handoff");
    if (/\bradar\s+land\b/.test(cmd) && role.name !== "lead")
      return deny("landing a ticket on its trunk is the lead's or the person's: hand back for review, and say it's ready to land");
    if (
      /\bradar\s+trunks?\s+(create|land|pull-fast-forward|open-pr|rebase-onto-base|push-rebased|adopt|assign)\b/.test(cmd) &&
      role.name !== "lead"
    )
      return deny("moving a trunk is the lead's or the person's: hand back, and say what should land or be pushed");
    if (/\bradar\s+trunks?\s+(land-branch|push-fast-forward)\b/.test(cmd) && !["lead", "coder"].includes(role.name))
      return deny("only the lead, or a coder whose ticket owns the trunk, moves a trunk");
    if (/\bradar\s+proposal\b/.test(cmd) && role.name !== "lead")
      return deny("deciding a worker's proposal is the lead's (after checking it against the code)");
    if (/\bradar\s+models?\s+(key|server|enable|disable|reset|pick|add|budget|note|privacy\s+(on|off)|checked|unchecked)\b/.test(cmd))
      return deny(
        "which harnesses, connections, models and effort levels may be used, and what they may spend, is the person's to set (the Models page): suggest the change instead",
      );
    // Which machines work for this one, and the doors between them, are the person's: a join code is a credential.
    if (/\bradar\s+(machines?\s+(add|remove)|hub|node\s+(join|run))\b/.test(cmd))
      return deny("adding, removing and connecting worker machines is the person's: suggest the command instead");
    if (/\bradar\s+models?\s+route\b/.test(cmd) && role.name !== "lead")
      return deny("which model runs each role is the lead's or the person's call");
    if ((/\bradar\s+pr\s+shepherd\b/.test(cmd) || /\bradar\s+patch\s+prs?\b/.test(cmd)) && role.name !== "lead")
      return deny("which PRs Radar spends workers on is the lead's or the person's call: say in your handoff if one should change");
    if (/\bradar\s+pr\s+(adopt|takeover|drop|close|round)\b/.test(cmd) && role.name !== "lead")
      return deny("which PRs Radar follows is the person's call (or the lead's, with them): suggest the command");
    if (/\bradar\s+(repo\s+add|create\s+repos?)\b/.test(cmd) && !role.configures.includes("repo"))
      return deny("adding a repo is the person's call: suggest the command instead");
    if (!role.commits && GIT_CHANGES.test(cmd))
      return deny(
        `the ${role.name} role doesn't change the branch it's on (no commits, merges, rebases, resets or branch switches): look, run and report; Radar discards what's left in the checkout`,
      );
    // Off on purpose (the person's decision, 2026-12-01): a read-only role's shell used to run only commands on an
    // allowlist (READ_ONLY). It blocked the work those roles exist for: a researcher couldn't `cd` into a repo, run
    // `git -C <repo> log`, `git fetch`, or even `radar --help`, and spent its run probing which forms got through.
    // Widening the list command by command is the hacky version of the same rule, so there is none: read-only roles
    // run what any worker may. What still holds for them: everything in BASH_DENY (no push, no PR or outbound writes,
    // no secrets, no pointing git at another repo), no Edit/Write tool, no history changes in the checkout they're in
    // (GIT_CHANGES, above), and no shell writes outside a temp dir (the touches loop, above): a rule about what's
    // written, not a list of commands. A role without a shell (Codex reading through one) still gets read-only
    // commands only: that's `shellReads`, which decides whether it may use the shell at all.
    // if (role.readOnly || shellReads) {
    //   const why = readOnlyProblem(role, cmd);
    //   if (why) return deny(why);
    // }
  }
  return { allow: true };
}

/** The longest message the web UI types into Radar's tab: a real message fits; a pasted file belongs in a ticket. */
export const TYPED_MAX = 8000;

/** Why `actor` may not type `text` into Radar's own tab from the web UI (src/lead/chat.ts), or null. Typing there is
 *  the person talking, with their authority, so:
 *   - only the person may: the UI's actor is `human:<you> via ui`; an agent never holds the UI's token, and if one ever
 *     reached this it would be speaking as the person;
 *   - only words: a first `/` or `!` turns the agents' input boxes into something else (a slash command that changes
 *     the session or its settings, a shell line that runs at once without a tool call, so without this policy's
 *     veto). Those stay things the person types in the tab themselves;
 *   - the text is the person's message, not keystrokes: control characters and escape sequences are taken out before
 *     this is asked (lead-chat's `cleanTyped`), so nothing typed can move the cursor, answer a prompt or press a key. */
export function typedProblem(actor: string, text: string): string | null {
  if (!actor.startsWith("human:")) return "only you can talk to Radar from the web UI";
  const t = text.trim();
  if (!t) return "an empty message";
  if (t.length > TYPED_MAX)
    return `that's ${t.length} characters; Radar's tab takes up to ${TYPED_MAX} from here (put a long text in a ticket or a note, and point Radar at it)`;
  // Every line, not only the first: a tab that took a line break as Enter would read each line as a new input.
  const bad = t
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^[/!]/.test(l));
  if (bad)
    return `a line from here can't start with ${bad[0]}: in Radar's tab that runs a ${bad[0] === "/" ? "slash command" : "shell line"} instead of talking to Radar. Type it in the tab yourself`;
  return null;
}

/** Why a command isn't one a read-only role may run (each segment's command on the list, no writing to files), or null. */
function readOnlyProblem(role: Role, cmd: string): string | null {
  for (const seg of segments(cmd)) {
    const words = seg.replace(/^(\w+=\S+\s+)+/, "").split(/\s+/);
    const one = words[0] ?? "";
    const two = `${one} ${words[1] ?? ""}`;
    const three = `${two} ${words[2] ?? ""}`;
    if (one === "gh")
      return `the ${role.name} role is read-only and agents don't hold GitHub credentials: \`radar pr show owner/repo#n\` has the PR's checks, state and open threads (Radar reads it every minute), and git log/diff/show the code`;
    if (!READ_ONLY.has(one) && !READ_ONLY.has(two) && !READ_ONLY.has(three))
      return `the ${role.name} role is read-only: \`${seg.slice(0, 60)}\` isn't on its list`;
    if (/\s>{1,2}\s*[^&]/.test(seg)) return `the ${role.name} role is read-only: no redirecting output to files`;
  }
  return null;
}
