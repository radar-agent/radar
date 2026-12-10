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
/** Words of a shell segment, quotes removed (`-f query='mutation …'` is one word), backslash escapes undone. */
export function words(seg: string): string[] {
  const out: string[] = [];
  let cur: string | null = null;
  let quote: string | null = null;
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i] as string;
    if (quote) {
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

/** Shell segments of a command (split on ; && || | & and newlines outside quotes), each trimmed. */
export function segments(cmd: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i] as string;
    if (quote) {
      if (ch === "\\" && quote === '"') {
        cur += ch + (cmd[i + 1] ?? "");
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      cur += ch;
    } else if (ch === "\\") {
      cur += ch + (cmd[i + 1] ?? "");
      i++;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "\n" || ch === ";" || ch === "|" || ch === "&") {
      // `2>&1` and `&>` are redirections, not a separator.
      if (ch === "&" && (cmd[i - 1] === ">" || cmd[i + 1] === ">")) {
        cur += ch;
        continue;
      }
      out.push(cur);
      cur = "";
      if ((ch === "|" || ch === "&") && cmd[i + 1] === ch) i++;
    } else cur += ch;
  }
  out.push(cur);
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
const WRAPPERS = new Set(["sudo", "time", "env", "nice", "nohup", "exec", "command", "builtin", "xargs", "stdbuf", "caffeinate", "doas"]);
/** A segment's words with environment assignments and wrappers dropped: the program first. */
export function programWords(seg: string): string[] {
  const w = words(seg.replace(/^[({\s]+|[)}\s]+$/g, ""));
  while (w.length) {
    const first = w[0] as string;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(first)) w.shift();
    else if (WRAPPERS.has(first)) {
      w.shift();
      while (w.length && /^-/.test(w[0] as string)) w.shift();
    } else if (first === "timeout") w.splice(0, /^\d/.test(w[1] ?? "") ? 2 : 1);
    else break;
  }
  return w;
}
const base = (p: string) => p.replace(/^.*\//, "");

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
  const add = (word: string | undefined, how: Touch["how"]) => {
    if (!word || /^&\d*$|^-$/.test(word)) return;
    const p = expandPath(word, here);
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
/** A git segment's subcommand and its arguments, past git's own options. */
export function gitArgs(seg: string): { sub: string; args: string[]; opts: string[] } | null {
  const w = programWords(seg);
  if (base(w[0] ?? "") !== "git") return null;
  let i = 1;
  const opts: string[] = [];
  while (i < w.length && /^-/.test(w[i] as string)) {
    opts.push(w[i] as string);
    if (GIT_OPTS_WITH_VALUE.has(w[i] as string)) opts.push(w[++i] ?? "");
    i++;
  }
  return { sub: w[i] ?? "", args: w.slice(i + 1), opts };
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

/** Flags whose value is prose: a note's body, a brief, a commit message, a reason. */
const TEXT_FLAG =
  /(^|\s)(--body|--brief|--title|--why|--message|--text|--note|--description|--summary|--handoff|--question|--answer|-m)(=|\s+)$/;
const blank = (s: string) => s.replace(/[^\n]/g, " ");

/** Programs that read a heredoc as code in a language other than the shell's. */
const INTERPRETER = /^(python[\d.]*|node|deno|bun|ruby|perl|php|lua)$/;

/** `cmd` with the prose it carries blanked out, so the rules judge only what runs. Blanked: the body of a heredoc fed to `cat` or `tee` (writing a file, or
 *  `$(cat <<'EOF' …)` as a flag's value), and the quoted value of a prose flag (--body, --brief, -m …). A heredoc fed to
 *  another language (`python3 - <<EOF`) keeps its words but loses its `<` and `>`. Never blanked: a heredoc fed to a
 *  shell or anything else (`bash <<EOF` is code), or text the shell would expand (`$(…)` or backticks in
 *  double quotes or under an unquoted delimiter), so text can't hide a command. */
export function withoutText(cmd: string): string {
  const heredocs = cmd.replace(
    /<<-?[ \t]*(['"]?)([A-Za-z_][\w-]*)\1([^\n]*)\n([\s\S]*?)\n([ \t]*)\2[ \t]*(?=\n|$)/g,
    (whole: string, q: string, tag: string, rest: string, body: string, indent: string, at: number) => {
      const line = cmd.slice(cmd.lastIndexOf("\n", at - 1) + 1, at);
      const fedTo = (line.split(/\|\||&&|[|;]|\$\(/).at(-1) ?? "").trim().split(/\s+/)[0] ?? "";
      const text = fedTo === "cat" || fedTo === "tee";
      if (!text && !INTERPRETER.test(fedTo)) return whole;
      if (!q && /\$\(|`/.test(body)) return whole;
      // Another language's code isn't shell: its `<` and `>` (`if i>0:`) aren't redirections. Its words stay.
      const kept = text ? blank(body) : body.replace(/[<>]/g, " ");
      return `<<${q}${tag}${q}${rest}\n${kept}\n${indent}${tag}`;
    },
  );
  return heredocs.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, (quoted: string, at: number) => {
    if (!TEXT_FLAG.test(heredocs.slice(Math.max(0, at - 40), at))) return quoted;
    if (quoted.startsWith('"') && /\$\(|`/.test(quoted)) return quoted;
    return quoted[0] + blank(quoted.slice(1, -1)) + quoted[0];
  });
}

/** The first program a shell command runs (git, pnpm, docker), for the usage ledger: past `cd`, environment
 *  assignments and wrappers (`sudo`, `time`, `timeout 60`, `env`), with its directory dropped. Null when there's none. */
export function program(cmd: string): string | null {
  for (const seg of segments(withoutText(cmd))) {
    const words = seg
      .replace(/^[({\s]+/, "")
      .split(/\s+/)
      .filter(Boolean);
    while (words.length) {
      const w = words[0] as string;
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || ["sudo", "time", "env", "nice", "exec", "command"].includes(w)) words.shift();
      else if (w === "timeout") words.splice(0, /^\d/.test(words[1] ?? "") ? 2 : 1);
      else break;
    }
    const first = words[0];
    if (!first || first === "cd" || first === "pushd" || first === "popd" || first === "export" || first === "set") continue;
    return first.replace(/^.*\//, "") || null;
  }
  return null;
}
