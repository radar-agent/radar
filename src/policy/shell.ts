// Reading a shell command the way the shell will run it, for the policy engine (src/policy/policy.ts): which program
// each part runs, which paths it writes, deletes or names, and where it sends data. Deterministic and conservative: a
// command whose meaning can't be worked out from its text is judged by what it could mean.
//
// This is a guardrail, not a sandbox: a script an agent writes and then runs can still hide a command (SECURITY.md).
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** macOS and Windows disks ignore case by default: `~/.RADAR` is `~/.radar` there. */
const CASELESS = process.platform === "darwin" || process.platform === "win32";

/** Automount points: touching a path under one can wait on the network, so it's taken as written. */
const AUTOMOUNT = /^\/(home|net|Network|mnt|media)(\/|$)/;

/** A path as the disk sees it: symlinks in the part that exists followed, case folded where the disk ignores case. */
export function canon(p: string, hops = 0): string {
  let head = resolve(p);
  if (AUTOMOUNT.test(head)) return CASELESS ? head.toLowerCase() : head;
  const tail: string[] = [];
  while (!existsSync(head)) {
    // A link whose target doesn't exist yet still decides where a write lands (a Write through it creates the target),
    // so it's followed too. The hop limit ends a loop of links.
    const link = danglingLink(head);
    if (link !== null && hops < 40) return canon(join(resolve(dirname(head), link), ...tail), hops + 1);
    const up = dirname(head);
    if (up === head) break;
    tail.unshift(head.slice(up.length).replace(/^[/\\]/, ""));
    head = up;
  }
  let real = head;
  try {
    real = realpathSync(head);
  } catch {
    // unreadable: keep it as written
  }
  const out = tail.length ? join(real, ...tail) : real;
  return CASELESS ? out.toLowerCase() : out;
}

const danglingLink = (p: string): string | null => {
  try {
    return lstatSync(p).isSymbolicLink() ? readlinkSync(p) : null;
  } catch {
    return null;
  }
};

/** Whether `p` is `dir` or inside it. Both should be canon()'d. */
export const within = (p: string, dir: string): boolean => {
  const r = relative(dir, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

const GLOB = /[*?[]/;
const segRe = (s: string) =>
  new RegExp(
    `^${s
      .replace(/[.+^${}()|\\]/g, "\\$&")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]")}$`,
    CASELESS ? "i" : "",
  );

/** Whether a path with wildcards could name `target` exactly (`exact`) or `target` or something inside it. */
export function globCouldName(glob: string, target: string, exact: boolean): boolean {
  const g = glob.split(sep).filter(Boolean);
  const t = target.split(sep).filter(Boolean);
  if (exact ? g.length !== t.length : g.length < t.length) return false;
  return t.every((seg, i) => {
    const gs = g[i] as string;
    if (gs === "**") return true;
    try {
      return GLOB.test(gs) ? segRe(gs).test(seg) : CASELESS ? gs.toLowerCase() === seg.toLowerCase() : gs === seg;
    } catch {
      return true; // a bracket expression we can't read could match anything
    }
  });
}

/** A path the shell will expand, as an absolute path; null when it depends on something only the shell knows (a
 *  variable from the environment, a command's output). */
export function expandPath(word: string, base: string): string | null {
  let w = word;
  const eq = /^--?[\w-]+=(.+)$/.exec(w);
  if (eq) w = eq[1] as string;
  w = w
    .replace(/^~(?=\/|$)/, homedir())
    .replace(/\$\{?HOME\}?(?=\/|$)/g, homedir())
    .replace(/\$\{?TMPDIR\}?(?=\/|$)/g, tmpdir())
    .replace(/\$\{?PWD\}?(?=\/|$)/g, base);
  if (/[$`]|^~/.test(w) || !w) return null;
  return resolve(base, w.replace(/\/{2,}/g, "/"));
}

// --------------------------------------------------------------------------------------------- the command's words
/** Where the parenthesis opened just before `i` closes (its index; the text's end when it doesn't). */
function closing(cmd: string, i: number): number {
  let quote = "";
  for (; i < cmd.length; i++) {
    const ch = cmd[i] as string;
    if (quote === "'") quote = ch === "'" ? "" : quote;
    else if (ch === "\\") i++;
    else if (ch === "$" && cmd[i + 1] === "(") i = closing(cmd, i + 2);
    else if (ch === '"') quote = quote ? "" : ch;
    else if (quote) continue;
    else if (ch === "'") quote = ch;
    else if (ch === "(") i = closing(cmd, i + 1);
    else if (ch === ")") return i;
  }
  return cmd.length;
}

/** The command substitution that starts at `i` (`$(…)`, backticks, and `<(…)` outside quotes), whole and its command. */
function substitution(cmd: string, i: number, quoted: boolean): { whole: string; command: string } | null {
  const ch = cmd[i] as string;
  const tick = ch === "`";
  if (!tick && !(cmd[i + 1] === "(" && (ch === "$" || (!quoted && (ch === "<" || ch === ">"))))) return null;
  const from = i + (tick ? 1 : 2);
  const next = tick ? cmd.indexOf("`", from) : closing(cmd, from);
  const to = next < 0 ? cmd.length : next;
  return { whole: cmd.slice(i, to + 1), command: cmd.slice(from, to) };
}

/** Words of a shell segment, quotes removed (`-f query='mutation …'` is one word, and so is `$(…)`), backslash escapes
 *  undone. */
export function words(seg: string): string[] {
  const out: string[] = [];
  let cur: string | null = null;
  let quote: string | null = null;
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i] as string;
    const sub = quote === "'" ? null : substitution(seg, i, quote !== null);
    if (sub) {
      cur = (cur ?? "") + sub.whole;
      i += sub.whole.length - 1;
    } else if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"') cur = (cur ?? "") + (seg[++i] ?? "");
      else cur = (cur ?? "") + ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur = cur ?? "";
    } else if (ch === "\\") cur = (cur ?? "") + (seg[++i] ?? "");
    else if (/\s/.test(ch)) {
      if (cur !== null) out.push(cur);
      cur = null;
    } else cur = (cur ?? "") + ch;
  }
  if (cur !== null) out.push(cur);
  return out;
}

/** Every command a shell line runs, each trimmed: split on ; && || | &, newlines and subshells outside quotes, with the
 *  ones inside `$(…)` and backticks, quoted or not, after the one that uses their output. */
export function segments(cmd: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inner: string[] = [];
  const end = () => {
    out.push(cur, ...inner);
    cur = "";
    inner = [];
  };
  let quote: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i] as string;
    const sub = quote === "'" ? null : substitution(cmd, i, quote !== null);
    if (ch === "\\" && quote !== "'") {
      cur += ch + (cmd[i + 1] ?? "");
      i++;
    } else if (sub) {
      inner.push(...segments(sub.command));
      cur += sub.whole;
      i += sub.whole.length - 1;
    } else if (quote) {
      if (ch === quote) quote = null;
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (/[\n;|&()]/.test(ch)) {
      // `2>&1` and `&>` are redirections, not a separator.
      if (ch === "&" && (cmd[i - 1] === ">" || cmd[i + 1] === ">")) {
        cur += ch;
        continue;
      }
      end();
      if ((ch === "|" || ch === "&") && cmd[i + 1] === ch) i++;
    } else cur += ch;
  }
  end();
  return out.map((s) => s.trim()).filter(Boolean);
}

/** The command as the rules should read it: what runs, however it's spelled.
 *  - `G=gh; $G pr merge` → `gh pr merge`: a variable set in the same command is replaced by its value;
 *  - `g\h`, `gi''t`, `"git" "push"` → git push: escapes and empty or whole-word quotes undone (`clean`);
 *  - `find . -exec gh … \;` → a command of its own;
 *  - `node …/bin/radar.js`, `…/bin/radar`, `node src/cli/main.ts`, `node src/cli.ts`, `'radar'` → radar.
 *  `code` keeps quotes (for reading words); `flat` has none (for the rules that match text). */
export function normalizeCommand(cmd: string): { code: string; flat: string } {
  let code = cmd.replace(/''|""/g, "");
  const vars = new Map<string, string>();
  for (const m of code.matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)=(\$\([^)]*\)|`[^`]*`|'[^']*'|"[^"]*"|[^\s;&|()]*)/g))
    vars.set(m[1] as string, (m[2] as string).replace(/^(['"])(.*)\1$/, "$2"));
  for (let pass = 0; pass < 3 && vars.size; pass++)
    code = code.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (whole, name: string) => vars.get(name) ?? whole);
  code = code.replace(/\s-(exec|execdir|ok|okdir)\s/g, " ; ");
  code = code.replace(/\\([A-Za-z0-9_./-])/g, "$1");
  // Only the text rules read `radar` this way; paths keep their real spelling (a checkout under ~/code/radar is a path).
  const flat = code
    .replace(/['"]/g, "")
    .replace(/(?:\bnode\s+)?\S*(?:bin\/radar\.js|src\/cli\.ts|src\/cli\/main\.ts)(?=\s|$)/g, "radar")
    .replace(/(?<![\w.-])\S*\/radar(?=\s|$)/g, "radar");
  return { code, flat };
}

/** Wrappers that run the command after them: `sudo`, `env A=b`, `nohup`, `timeout 60`, `xargs -0` … */
export const WRAPPERS = new Set([
  "sudo",
  "time",
  "env",
  "nice",
  "nohup",
  "exec",
  "command",
  "builtin",
  "xargs",
  "stdbuf",
  "caffeinate",
  "doas",
]);
/** Words of the shell's own that come before a command: `do rm x`, `if ! grep …`. */
const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{"]);
/** A segment's words with environment assignments, wrappers and the shell's own words dropped: the program first. */
export function programWords(seg: string): string[] {
  const w = words(seg.replace(/^[({\s]+|[)}\s]+$/g, ""));
  while (w.length) {
    const first = w[0] as string;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(first) || KEYWORDS.has(first)) w.shift();
    else if (WRAPPERS.has(first)) {
      w.shift();
      while (w.length && /^(-.*|\d+|\{\})$/.test(w[0] as string)) w.shift();
    } else if (first === "timeout") w.splice(0, /^\d/.test(w[1] ?? "") ? 2 : 1);
    else break;
  }
  return w;
}
const base = (p: string) => p.replace(/^.*\//, "");

export const SHELLS = new Set(["bash", "sh", "zsh", "dash", "eval"]);
/** Every program a command runs, with its arguments, wherever it sits: after `&&` or `|`, in a loop, inside `$(…)`,
 *  behind wrappers, or in another shell's string (`bash -c "…"`, `eval`). */
export function programs(code: string): { prog: string; args: string[] }[] {
  return segments(code).flatMap((seg) => {
    const [first, ...args] = programWords(seg);
    if (!first) return [];
    const prog = base(first);
    const at = args.findIndex((a) => /^-\w*c$/.test(a));
    const inner = !SHELLS.has(prog) ? "" : prog === "eval" ? args.join(" ") : at < 0 ? "" : (args[at + 1] ?? "");
    return [{ prog, args }, ...(inner ? programs(inner) : [])];
  });
}

/** What names processes by something other than an id the caller holds. */
const FINDERS = new Set(["pgrep", "pidof", "ps", "lsof", "fuser"]);
/** Why a command stops processes it found instead of ones it started, or null. Ids it holds are fine: `kill 4242`,
 *  `kill $!`, `kill $(cat server.pid)`. */
export function killProblem(code: string): string | null {
  const all = programs(code);
  const finds = all.some((p) => FINDERS.has(p.prog));
  for (const { prog, args } of all) {
    if (prog === "pkill" || prog === "killall") return `\`${prog}\``;
    if (prog === "fuser" && args.some((a) => /^-\w*k/.test(a) || a === "--kill")) return "`fuser -k`";
    if (prog !== "kill") continue;
    const signal = /^-[sn]$/.test(args[0] ?? "") ? 2 : /^-./.test(args[0] ?? "") ? 1 : 0;
    const ids = args.slice(signal).filter((a) => a !== "--");
    if (ids.includes("-1")) return "`kill -1` (every process there is)";
    if (finds && (!ids.length || ids.some((a) => /[$`{]/.test(a) && a !== "$!"))) return "`kill` on what a search found";
  }
  return null;
}

// --------------------------------------------------------------------------------------------- paths it touches
/** The files a segment redirects output into (`> f`, `>> f`, `2> f`, `&> f`, `>| f`, `x>f`), read outside quotes: a
 *  `->` inside a quoted pattern isn't one. Duplicating a descriptor (`2>&1`, `>&2`) isn't a file. */
export function redirects(seg: string): string[] {
  const out: string[] = [];
  let quote: string | null = null;
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i] as string;
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch !== ">" || seg[i - 1] === "<") continue;
    let j = i + 1;
    if (seg[j] === ">" || seg[j] === "|") j++;
    while (seg[j] === " " || seg[j] === "\t") j++;
    if (seg[j] === "&" || seg[j] === "(") {
      i = j;
      continue;
    }
    const rest = seg.slice(j);
    const word = words(rest.replace(/^((?:'[^']*'|"(?:[^"\\]|\\.)*"|\\.|[^\s;&|<>()])*).*$/s, "$1"))[0];
    if (word) out.push(word);
    i = j;
  }
  return out;
}

export type Touch = { path: string; how: "write" | "delete" };

/** Arguments that aren't options. */
const positional = (args: string[]) => args.filter((a) => !/^-/.test(a) || a === "-");

/** The paths a command writes or deletes, resolved against `cwd` and any `cd` before them, and every path-like word it
 *  names (`named`: for secrets, whatever reads them). Paths that depend on the shell (a variable, a command's output)
 *  are left out of `touches`; `unknown` says some were. */
export function touches(code: string, cwd: string): { touches: Touch[]; named: { path: string; prog: string }[]; unknown: boolean } {
  const out: Touch[] = [];
  const named: { path: string; prog: string }[] = [];
  let unknown = false;
  let here = cwd;
  const add = (word: string | undefined, how: Touch["how"], at = here) => {
    if (!word || /^&\d*$|^-$/.test(word)) return;
    const p = expandPath(word, at);
    if (p) out.push({ path: p, how });
    else unknown = true;
  };
  for (const seg of segments(code)) {
    const all = words(seg);
    const segProg = base(programWords(seg)[0] ?? "");
    for (const w of all) {
      const p = /^[~/.$]|\//.test(w) || /^[\w.-]+$/.test(w) ? expandPath(w, here) : null;
      if (p) named.push({ path: p, prog: segProg });
    }
    for (const target of redirects(seg)) add(target, "write");
    const w = programWords(seg).filter((x) => !/^(?:\d|&)?>>?/.test(x));
    const prog = base(w[0] ?? "");
    const args = w.slice(1);
    const pos = positional(args);
    if (prog === "cd" || prog === "pushd") {
      const to = pos[0] ? expandPath(pos[0], here) : homedir();
      if (to) here = to;
      else unknown = true;
      continue;
    }
    switch (prog) {
      case "tee":
      case "touch":
      case "mkdir":
      case "truncate":
        for (const a of pos) add(a, "write");
        break;
      case "rm":
      case "rmdir":
      case "unlink":
      case "shred":
      case "srm":
        for (const a of pos) add(a, "delete");
        break;
      case "chmod":
      case "chown":
      case "chgrp":
      case "chflags":
      case "xattr":
        for (const a of pos.slice(1)) add(a, "write");
        break;
      case "cp":
      case "install":
      case "ln":
      case "rsync":
      case "ditto":
        add(pos.at(-1), "write");
        break;
      case "mv":
        for (const a of pos) add(a, "write");
        break;
      case "sed":
      case "gsed":
      case "perl": {
        if (!args.some((a) => /^-[a-zA-Z]*i|^--in-place/.test(a))) break;
        const scripted = args.some((a) => /^(-e|-f|--expression|--file)/.test(a));
        const files = args.filter((a, i) => !/^-/.test(a) && !/^(-e|-f|--expression|--file)$/.test(args[i - 1] ?? ""));
        for (const a of scripted ? files : files.slice(1)) add(a, "write");
        break;
      }
      case "dd":
        for (const a of args) if (a.startsWith("of=")) add(a.slice(3), "write");
        break;
      case "find": {
        const starts: string[] = [];
        for (const a of args) {
          if (/^[-(!]/.test(a)) break;
          starts.push(a);
        }
        if (args.includes("-delete")) for (const a of starts.length ? starts : ["."]) add(a, "delete");
        break;
      }
      case "sqlite3":
      case "sqlite": {
        // Opening a database read-only, or running only reads on it, isn't a write.
        const sql = pos.slice(1);
        const reads =
          sql.length > 0 &&
          sql.every((q) =>
            /^\s*(select|with|pragma|explain)\b|^\s*\.(tables|schema|indexes|indices|headers|mode|dump|fullschema)\b/i.test(q),
          );
        if (!args.includes("-readonly") && !reads) add(pos[0], "write");
        break;
      }
      case "git": {
        // Relative to the directory `git -C` runs in.
        const g = splitGit(args);
        const at = g.opts.indexOf("-C");
        const dir = at < 0 ? here : expandPath(g.opts[at + 1] ?? "", here);
        for (const f of gitFiles(g)) {
          if (dir) add(f, "write", dir);
          else unknown = true;
        }
        break;
      }
      case "curl":
      case "wget": {
        // curl -o FILE; wget -O FILE (wget's -o is its log, also a file it writes).
        const out = prog === "curl" ? /^(-o|--output)$/ : /^(-O|--output-document|-o|--output-file|-a|--append-output)$/;
        for (let i = 0; i < args.length; i++) if (out.test(args[i] as string)) add(args[i + 1], "write");
        break;
      }
    }
  }
  return { touches: out, named, unknown };
}

// --------------------------------------------------------------------------------------------- the network
const LOCAL_HOST = /^(localhost|127(?:\.\d+){3}|\[::1\]|::1|0\.0\.0\.0)$/i;
/** Programs that talk to another machine directly, outside anything Radar can see. */
const RAW_NET = new Set(["nc", "ncat", "netcat", "socat", "telnet", "ssh", "scp", "sftp", "ftp", "tftp", "mosh"]);
const SEND = {
  curl: /^(-d|--data|--data-\w+|--json|-F|--form|--form-string|-T|--upload-file)$|^(-d|-F|-T).|^--(data|data-\w+|json|form|form-string|upload-file)=/,
  wget: /^--(post-data|post-file|body-data|body-file)(=|$)/,
};
const METHOD = /^(-X|--request|--method)$|^(-X|--request=|--method=)(.*)$/;

/** Why a segment sends data off this machine, or null: a request that uploads, posts or changes something (anywhere
 *  but this machine), a request built from a command's output, or a program that opens a raw connection. */
export function netProblem(seg: string): string | null {
  const w = programWords(seg);
  const prog = base(w[0] ?? "");
  const args = w.slice(1);
  if (RAW_NET.has(prog)) return `\`${prog}\` talks to another machine directly`;
  if (prog === "rsync" && args.some((a) => /^[\w.@-]+::?|^rsync:\/\//.test(a))) return "rsync to another machine";
  if (!["curl", "wget", "http", "https", "xh", "xhs"].includes(prog)) return null;
  // The hosts of the words that are URLs (a scheme, or host[:port][/path] with a dot or a local name); a flag's value
  // (`-X POST`, `-d a`) isn't one.
  const url =
    /^(?:[a-z][a-z0-9+.-]*:\/\/)(?:[^@/]*@)?(\[[^\]]+\]|[^/:?#]+)|^(localhost|\[[^\]]+\]|[\w-]+(?:\.[\w-]+)+)(?::\d+)?(?:[/?#]|$)/i;
  const hosts = args
    .filter((a) => !/^-/.test(a))
    .map((a) => url.exec(a))
    .filter((m) => m)
    .map((m) => (m?.[1] ?? m?.[2] ?? "") as string);
  const local = hosts.length > 0 && hosts.every((h) => LOCAL_HOST.test(h));
  if (local) return null;
  if (/\$\(|`/.test(seg)) return "a request built from a command's output (that's how data leaves in a URL)";
  const send = prog === "wget" ? SEND.wget : SEND.curl;
  if (args.some((a) => send.test(a))) return "a request that sends data";
  for (let i = 0; i < args.length; i++) {
    const m = METHOD.exec(args[i] as string);
    const method = (m?.[3] || (m ? args[i + 1] : "") || "").toUpperCase();
    if (m && method && !["GET", "HEAD", "OPTIONS"].includes(method)) return `an HTTP ${method}`;
  }
  // HTTPie: `http POST url a=b` sends, and so does any `key=value` or `key:=value` item.
  if (prog !== "curl" && prog !== "wget" && args.some((a, i) => /^(POST|PUT|PATCH|DELETE)$/i.test(a) || (i > 0 && /^[\w.-]+:?=/.test(a))))
    return "a request that sends data";
  return null;
}

// --------------------------------------------------------------------------------------------- git config
const GIT_OPTS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);
export type GitCall = { sub: string; args: string[]; opts: string[] };
/** A git command's words after `git`: its own options (`-C dir`, `-c a=b`, `--no-pager`), its subcommand and that's
 *  arguments. */
export function splitGit(w: string[]): GitCall {
  let i = 0;
  const opts: string[] = [];
  while (i < w.length && /^-/.test(w[i] as string)) {
    opts.push(w[i] as string);
    if (GIT_OPTS_WITH_VALUE.has(w[i] as string)) opts.push(w[++i] ?? "");
    i++;
  }
  return { sub: w[i] ?? "", args: w.slice(i + 1), opts };
}
/** A git segment's subcommand and its arguments, past git's own options. */
export function gitArgs(seg: string): GitCall | null {
  const w = programWords(seg);
  return base(w[0] ?? "") === "git" ? splitGit(w.slice(1)) : null;
}

/** The files a git command writes beside the repository's own state: a diff's or log's `--output`, an archive, a
 *  bundle, patches (into `-o <dir>`, else the directory it runs in). */
function gitFiles(g: GitCall): string[] {
  const values = (...names: string[]) =>
    g.args.flatMap((a, i) => {
      if (names.includes(a)) return [g.args[i + 1] ?? ""];
      const eq = /^(--[\w-]+)=(.*)$/s.exec(a);
      return eq && names.includes(eq[1] as string) ? [eq[2] as string] : [];
    });
  const out = values("--output");
  if (g.sub === "archive") out.push(...values("-o"));
  if (g.sub === "bundle" && g.args[0] === "create")
    out.push(
      ...g.args
        .slice(1)
        .filter((a) => !a.startsWith("-"))
        .slice(0, 1),
    );
  if (g.sub === "format-patch" && !g.args.includes("--stdout")) {
    const dir = values("-o", "--output-directory");
    out.push(...(dir.length ? dir : ["."]));
  }
  return out.filter(Boolean);
}

const CONFIG_READ_FLAGS =
  /^(--get|--get-all|--get-regexp|--get-urlmatch|--get-color|--get-colorbool|-l|--list|--show-origin|--show-scope|--name-only|-z|--null|--includes|--no-includes|--global|--system|--local|--worktree|--bool|--int|--bool-or-int|--path|--expiry-date|--type(=.*)?|--default(=.*)?|-f|--file(=.*)?|--blob(=.*)?|--fixed-value)$/;
/** Whether `git config …` changes a setting (as opposed to reading one). */
export function gitConfigWrites(args: string[]): boolean {
  const [first = ""] = args;
  if (["get", "list"].includes(first)) return false;
  if (["set", "unset", "edit", "rename-section", "remove-section"].includes(first)) return true;
  if (args.some((a) => /^(--add|--unset|--unset-all|--replace-all|--rename-section|--remove-section|-e|--edit)$/.test(a))) return true;
  if (args.some((a) => /^(--get|--get-all|--get-regexp|--get-urlmatch|-l|--list)$/.test(a))) return false;
  const rest = args.filter((a, i) => !CONFIG_READ_FLAGS.test(a) && !/^(--type|--default|-f|--file|--blob)$/.test(args[i - 1] ?? ""));
  return rest.length >= 2;
}
