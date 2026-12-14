// Plugins Radar makes itself. Each is drafted in ~/.radar/plugins-drafts/<name>/, a git repository of its own, where a
// worker writes and tests it; releasing puts the draft's last commit in use, the way `radar plugin add` puts in a git
// source (a clone, so only what's committed is released, never an install's leftovers). After that, the draft is the
// plugin's source: each release shows what changed before it moves. The lead releases (once the person has said yes
// to the plugin); a worker only drafts.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Actor, type Db, event } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { findPlugin, type Plugin, readPlugin } from "./plugins.ts";
import { abandon, addStaged, applyUpdate, type Change, compare, SourceError, stageOrigin, unchanged } from "./sources.ts";

export const draftsDir = (home: Home) => join(home.root, "plugins-drafts");
export const draftDir = (home: Home, name: string) => join(draftsDir(home), name);

const NAME = /^[a-z][a-z0-9-]{1,40}$/;
/** Commits in a draft are Radar's, whoever's machine it is. */
const GIT_AS = ["-c", "user.name=Radar", "-c", "user.email=radar@localhost", "-c", "commit.gpgsign=false"];
const git = (dir: string, args: string[]) => run("git", ["-C", dir, ...GIT_AS, ...args], { timeoutMs: 60_000 });

/** Starts a draft: a plugin with one skill, its manifest and a .gitignore, committed. Any agent may start one: a draft
 *  runs nothing until it's released. */
export function newDraft(c: { db: Db; home: Home }, actor: Actor, name: string, description: string): string {
  if (!NAME.test(name)) throw new SourceError("a plugin's name is lowercase letters, digits and dashes, 2 to 41 characters");
  if (!description.trim()) throw new SourceError('a plugin needs a description: what it does and when to use it (--description "…")');
  const dir = draftDir(c.home, name);
  if (existsSync(dir)) throw new SourceError(`there's already a draft ${name}: ${dir}`);
  const taken = findPlugin(c.home, name);
  if (taken && taken.origin !== "made by Radar")
    throw new SourceError(`there's already a plugin ${name} (${taken.origin}): name the draft something else`);
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(dir, "skills", name), { recursive: true });
  const about = description.replace(/\s*\n\s*/g, " ").trim();
  writeFileSync(
    join(dir, ".claude-plugin", "plugin.json"),
    `${JSON.stringify({ name, version: "0.1.0", description: about, metadata: { radar: {} } }, null, 2)}\n`,
  );
  writeFileSync(
    join(dir, "skills", name, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${about}\n---\n\nThe steps, for an agent that has never done this before.\n`,
  );
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n.venv/\n__pycache__/\n*.pyc\n");
  const init = run("git", ["init", "--quiet", dir], { timeoutMs: 60_000 });
  if (!init.ok) throw new SourceError(`couldn't start a git repository in ${dir}: ${init.stderr.trim()}`);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "--quiet", "-m", `Start ${name}`]);
  event(c.db, actor, "plugin_drafted", null, { plugin: name, dir });
  return dir;
}

export type Release =
  | { kind: "added"; plugin: Plugin; sha: string | null; dirty: string[] }
  | { kind: "unchanged"; sha: string | null; dirty: string[] }
  | { kind: "changes"; change: Change; sha: string | null; dirty: string[]; applied: Plugin | null };

/** Puts draft `name`'s last commit in use: added the first time, then an update that's shown until `yes`. What isn't
 *  committed stays out, and is listed (`dirty`) so it isn't lost by surprise. */
export function releaseDraft(c: { db: Db; home: Home }, actor: Actor, name: string, o: { yes?: boolean } = {}): Release {
  const dir = draftDir(c.home, name);
  if (!existsSync(join(dir, ".git")))
    throw new SourceError(`no draft ${name} (radar plugin draft ${name} --description "…" starts one in ${dir})`);
  const status = git(dir, ["status", "--porcelain"]);
  const dirty = status.stdout
    .split("\n")
    .map((l) => l.slice(3).trim())
    .filter(Boolean);
  const draft = readPlugin(c.home, dir);
  if (!draft) throw new SourceError(`${dir} isn't a plugin: it needs .claude-plugin/plugin.json or a skills/ folder`);
  if (draft.name !== name) throw new SourceError(`the draft in ${dir} calls itself ${draft.name}: its name must be ${name}`);
  const errors = draft.problems.filter((p) => p.level === "error");
  if (errors.length)
    throw new SourceError(
      `fix the draft first (radar plugin check --draft ${name}): ${errors.map((p) => `${p.where}: ${p.says}`).join("; ")}`,
    );
  const cur = findPlugin(c.home, name);
  if (cur && cur.origin === "added")
    throw new SourceError(`there's already a plugin ${name} the person added: a draft can't replace it. Name the draft something else`);
  const s = stageOrigin(c.home, { kind: "git", url: dir, ref: null, subdir: null }, undefined, dir);
  try {
    if (!cur || cur.origin === "built-in") {
      const plugin = addStaged(c, actor, s, { draft: true });
      return { kind: "added", plugin, sha: s.sha, dirty };
    }
    const change = compare(cur, s.plugin);
    if (unchanged(change)) {
      abandon(c.home, s);
      return { kind: "unchanged", sha: s.sha, dirty };
    }
    if (!o.yes) {
      abandon(c.home, s);
      return { kind: "changes", change, sha: s.sha, dirty, applied: null };
    }
    return { kind: "changes", change, sha: s.sha, dirty, applied: applyUpdate(c, actor, s, { draft: true }) };
  } catch (e) {
    abandon(c.home, s);
    throw e;
  }
}
