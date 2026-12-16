// What a git command changes in the checkout it runs in, by subcommand and flags, for the roles that may not change it
// (src/policy/policy.ts): a role that doesn't commit keeps its branch, and a read-only role keeps its working tree too.
// The files a git command writes beside the repository (`--output`, patches, archives) are judged as writes
// (src/policy/shell.ts `touches`); a git config write is refused for everyone on its own.
import { type GitCall, splitGit } from "./shell.ts";

/** What a git command changes: `branch` moves HEAD or a local branch, or writes history (commit, merge, reset, switch,
 *  a fetch into a local branch, a stash); `tree` changes the working tree, the index or the repository's settings and
 *  housekeeping (add, restore, checkout of paths, apply, remote add, gc), and is what an unknown subcommand counts as;
 *  null changes none of these, though it may write objects, remote-tracking refs and caches (fetch, merge-tree,
 *  status). */
export type GitChange = "branch" | "tree" | null;

/** Subcommands that only read, whatever their flags (a file they write with `--output` is judged as a write). */
const READS = new Set([
  "",
  "annotate",
  "blame",
  "cat-file",
  "check-attr",
  "check-ignore",
  "check-mailmap",
  "check-ref-format",
  "cherry",
  "config",
  "count-objects",
  "describe",
  "diff",
  "diff-files",
  "diff-index",
  "diff-tree",
  "for-each-ref",
  "fsck",
  "get-tar-commit-id",
  "hash-object",
  "help",
  "log",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "merge-base",
  "merge-tree",
  "name-rev",
  "range-diff",
  "rev-list",
  "rev-parse",
  "shortlog",
  "show",
  "show-branch",
  "show-ref",
  "status",
  "var",
  "verify-commit",
  "verify-pack",
  "verify-tag",
  "version",
  "whatchanged",
  "write-tree",
  // They write files only where asked (`touches`), never the checkout's state.
  "archive",
  "format-patch",
]);
/** Subcommands that change the branch whatever their flags. */
const BRANCH = new Set([
  "am",
  "cherry-pick",
  "commit",
  "commit-tree",
  "filter-branch",
  "merge",
  "pull",
  "push",
  "rebase",
  "replace",
  "reset",
  "revert",
  "switch",
  "symbolic-ref",
  "update-ref",
]);
/** Subcommands whose first word says whether they read (`git stash list`, `git remote -v`); `""` is none given. A
 *  bundle it creates is a file it writes (`touches`). */
const VERBS: Record<string, { reads: string[]; else: Exclude<GitChange, null> }> = {
  stash: { reads: ["list", "show"], else: "branch" },
  notes: { reads: ["", "list", "show"], else: "branch" },
  reflog: { reads: ["", "show", "exists", "list"], else: "branch" },
  bisect: { reads: ["log", "view", "visualize", "terms"], else: "branch" },
  remote: { reads: ["", "show", "get-url", "update", "prune"], else: "tree" },
  worktree: { reads: ["list"], else: "tree" },
  submodule: { reads: ["", "status", "summary"], else: "tree" },
  "sparse-checkout": { reads: ["list"], else: "tree" },
  bundle: { reads: ["verify", "list-heads", "create"], else: "tree" },
};

const flagsOf = (args: string[]) => args.filter((a) => a.startsWith("-") && a !== "-");
/** Its words that aren't options; `-` (the branch before, in `git checkout -`) is one. */
const positional = (args: string[]) => args.filter((a) => !a.startsWith("-") || a === "-");
/** Whether a short-option cluster (`-vv`, `-rd`) or a long option is one of these. */
const has = (args: string[], short: string, long: string[]) =>
  flagsOf(args).some((a) =>
    /^-[A-Za-z]/.test(a) ? [...a.slice(1)].some((c) => short.includes(c)) : long.includes(a.split("=")[0] as string),
  );

/** `git branch` and `git tag` list unless asked to change something, or given a name outside list mode (`git branch x`
 *  creates x; `git branch -v x` too). */
function listsOr(args: string[], mutating: { short: string; long: string[] }, listing: { short: string; long: string[] }): GitChange {
  if (has(args, mutating.short, mutating.long)) return "branch";
  // The values of list mode's own options aren't names.
  const names = args.filter(
    (a, i) => !a.startsWith("-") && !/^--(contains|no-contains|merged|no-merged|points-at|sort|format)$/.test(args[i - 1] ?? ""),
  );
  return names.length && !has(args, listing.short, listing.long) ? "branch" : null;
}

/** What `git <sub> <args>` changes (GitChange). */
export function gitChange({ sub, args }: Pick<GitCall, "sub" | "args">): GitChange {
  if (READS.has(sub)) return null;
  if (BRANCH.has(sub)) return "branch";
  const verbs = VERBS[sub];
  if (verbs) return verbs.reads.includes(positional(args)[0] ?? "") ? null : verbs.else;
  switch (sub) {
    case "grep":
      // -O runs a program on the files it finds.
      return has(args, "O", ["--open-files-in-pager"]) ? "tree" : null;
    case "fetch": {
      // Remote-tracking refs and tags are the remote's; a refspec into anything else writes a local branch.
      if (has(args, "u", ["--update-head-ok"])) return "branch";
      if (has(args, "", ["--upload-pack"])) return "tree";
      const VALUE = /^(--depth|--deepen|--shallow-since|--shallow-exclude|-o|--server-option|--negotiation-tip|--refmap|-j|--jobs)$/;
      const specs = args.filter((a, i) => !a.startsWith("-") && !VALUE.test(args[i - 1] ?? ""));
      return specs.some((s) => s.includes(":") && !/^(refs\/remotes\/|refs\/tags\/)/.test(s.slice(s.indexOf(":") + 1))) ? "branch" : null;
    }
    case "branch":
      return listsOr(
        args,
        {
          short: "dDmMcCfut",
          long: ["--delete", "--move", "--copy", "--force", "--set-upstream-to", "--unset-upstream", "--edit-description", "--track"],
        },
        { short: "lar", long: ["--list", "--all", "--remotes", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at"] },
      );
    case "tag":
      return listsOr(
        args,
        { short: "dasumFfe", long: ["--delete", "--annotate", "--sign", "--local-user", "--message", "--file", "--force", "--edit"] },
        { short: "lnv", long: ["--list", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at", "--verify"] },
      );
    case "checkout": {
      if (has(args, "bB", ["--orphan", "--detach"])) return "branch";
      if (args.includes("--") || has(args, "pm", ["--patch", "--pathspec-from-file", "--ours", "--theirs", "--merge", "--conflict"]))
        return "tree";
      const named = positional(args).length;
      return named === 0 ? null : named === 1 ? "branch" : "tree";
    }
    case "apply":
      return has(args, "", ["--check", "--stat", "--numstat", "--summary"]) && !has(args, "", ["--apply", "--index", "--cached"])
        ? null
        : "tree";
  }
  return "tree";
}

/** Every git command in a command line, wherever it runs: after `&&` or `|`, inside `$(…)`, in a shell's `-c` string,
 *  behind `xargs`. Read from the text with quotes taken out (and its prose already blanked), so none is missed; `git`
 *  only counts where a command starts (or as a path's last part), so `--exclude-dir=.git` isn't one. */
export function gitCommands(flat: string): GitCall[] {
  return [...flat.matchAll(/(?:^|[\s;&|(`])(?:[^\s;&|()`]*\/)?git(?=\s|$)([^;&|\n)`]*)/g)].map((m) =>
    splitGit((m[1] ?? "").split(/\s+/).filter(Boolean)),
  );
}
