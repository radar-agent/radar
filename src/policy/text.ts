// What in a command line is text, not code: a handoff, a note's body, a question, a commit message, a heredoc fed to
// `cat`. The policy (src/policy/policy.ts) judges a command with its text blanked, so a command or a path written in a
// message is never read as one. What the shell itself runs inside text stays: `$(…)` and backticks outside single
// quotes, and a heredoc whose delimiter is unquoted and expands.
import { segments, WRAPPERS } from "./shell.ts";

/** Flags whose value is prose in any program: a commit's message, a PR's body, a note's, a reason. */
const PROSE_FLAGS = new Set([
  "body",
  "brief",
  "title",
  "why",
  "message",
  "text",
  "note",
  "description",
  "summary",
  "handoff",
  "question",
  "answer",
]);
/** Programs that take a heredoc as text to store: its body is data. */
const TEXT_READERS = new Set(["cat", "tee"]);
/** Programs that read a heredoc as code in a language other than the shell's. */
const INTERPRETER = /^(python[\d.]*|node|deno|bun|ruby|perl|php|lua)$/;
/** Programs that run what reaches them on stdin (`… | bash`, `… | xargs git`): text piped into one is code. */
const RUNS_INPUT = /^(bash|sh|zsh|dash|ksh|fish|eval|source|\.|xargs|parallel)$/;
/** Shell words that come before a command's program (`if radar …; then`, `{ git log; }`). */
const KEYWORDS = new Set(["!", "{", "if", "then", "else", "elif", "do", "while", "until"]);
/** How Radar is run when it isn't on the PATH: `node …/bin/radar.js`, `node src/cli/main.ts`. */
const RADAR_ENTRY = /(?:^|\/)(?:bin\/radar\.js|src\/cli\.ts|src\/cli\/main\.ts)$/;

/** Which of a `radar` command line's words (those after `radar`) its command takes as free text, by its own
 *  declaration (src/cli/command.ts `text`). Set by the command line when its table loads; unset, none are. */
let radarText: (argv: string[]) => boolean[] = (argv) => argv.map(() => false);
export function setRadarText(of: (argv: string[]) => boolean[]): void {
  radarText = of;
}

/** A word as the shell reads it: `text` with quotes and escapes undone, where it sits, whether it's a redirection's
 *  file (or a here-string), and the commands it runs. */
type Word = { text: string; start: number; end: number; target: boolean; runs: Run[] };
/** A command run inside a word (`$(…)`, backticks, `<(…)`): its span, delimiters included, and its own text. */
type Run = { start: number; end: number; open: string; close: string; inner: string };
/** A heredoc's body, whether its delimiter was quoted (then nothing in it expands), and the simple command it feeds. */
type Heredoc = { start: number; end: number; quoted: boolean; seg: number };
/** A command line's simple commands as words, those whose output is piped into the next, its heredocs, and where a
 *  `$(…)` being read closes. */
type Scan = { segs: Word[][]; piped: Set<Word[]>; heredocs: Heredoc[]; end: number };

const REDIRECT = /&>>|&>|<<<|<<-|<<|>>|>\||<>|>&|<&|>|</y;

/** The run that starts at `i`, undefined if none does, null if it never closes. */
function runAt(cmd: string, i: number, quoted: boolean): Run | null | undefined {
  if (cmd[i] === "`") {
    let j = i + 1;
    while (j < cmd.length && cmd[j] !== "`") j += cmd[j] === "\\" ? 2 : 1;
    if (j >= cmd.length) return null;
    return { start: i, end: j + 1, open: "`", close: "`", inner: cmd.slice(i + 1, j).replace(/\\([`\\$])/g, "$1") };
  }
  const open = cmd.slice(i, i + 2);
  if (open !== "$(" && (quoted || (open !== "<(" && open !== ">("))) return undefined;
  const s = scanFrom(cmd, i + 2, true);
  if (!s) return null;
  return { start: i, end: s.end + 1, open, close: ")", inner: cmd.slice(i + 2, s.end) };
}

/** A heredoc's delimiter word at `j`: its text, and whether any of it was quoted. */
function delimiterAt(cmd: string, j: number): { tag: string; quoted: boolean; end: number } | null {
  let tag = "";
  let quoted = false;
  let k = j;
  for (; k < cmd.length; k++) {
    const c = cmd[k] as string;
    if (c === "'" || c === '"') {
      const e = cmd.indexOf(c, k + 1);
      if (e < 0) return null;
      tag += cmd.slice(k + 1, e);
      quoted = true;
      k = e;
    } else if (c === "\\") {
      tag += cmd[++k] ?? "";
      quoted = true;
    } else if (/[\s;|&<>()]/.test(c)) break;
    else tag += c;
  }
  return tag ? { tag, quoted, end: k } : null;
}

/** Reads `cmd` from `from` the way the shell does, to its end or (`inRun`) to the `)` that closes a `$(`. Null when
 *  a quote, a `$(` or a backtick never closes. */
function scanFrom(cmd: string, from: number, inRun: boolean): Scan | null {
  const segs: Word[][] = [[]];
  const piped = new Set<Word[]>();
  const heredocs: Heredoc[] = [];
  let pending: { tag: string; quoted: boolean; seg: number }[] = [];
  let w: Word | null = null;
  let target = false;
  let depth = 0;
  const seg = () => segs[segs.length - 1] as Word[];
  const open = (i: number): Word => {
    if (!w) {
      w = { text: "", start: i, end: i, target, runs: [] };
      target = false;
    }
    return w;
  };
  const shut = (i: number) => {
    if (!w) return;
    w.end = i;
    seg().push(w);
    w = null;
  };
  // The bodies of the heredocs opened on the line that just ended, which starts at `at`; returns where the line
  // after the last delimiter begins (its newline).
  const bodies = (at: number): number => {
    for (const h of pending) {
      let line = at;
      let closed = false;
      while (line <= cmd.length) {
        const nl = cmd.indexOf("\n", line);
        const lineEnd = nl < 0 ? cmd.length : nl;
        const text = cmd.slice(line, lineEnd).trim();
        // Inside `$(…)` the delimiter may sit right before the closing paren (`EOF)`).
        if (text === h.tag || (inRun && text.startsWith(h.tag) && /^\)+$/.test(text.slice(h.tag.length)))) {
          heredocs.push({ start: at, end: Math.max(at, line - 1), quoted: h.quoted, seg: h.seg });
          at = text === h.tag ? lineEnd : cmd.indexOf(h.tag, line) + h.tag.length;
          closed = true;
          break;
        }
        if (nl < 0) break;
        line = nl + 1;
      }
      if (!closed) {
        heredocs.push({ start: at, end: cmd.length, quoted: h.quoted, seg: h.seg });
        at = cmd.length;
        break;
      }
      if (cmd[at] === "\n" && h !== pending.at(-1)) at++;
    }
    pending = [];
    return at;
  };
  for (let i = from; i < cmd.length; i++) {
    const ch = cmd[i] as string;
    if (ch === "\\") {
      if (cmd[i + 1] !== "\n") open(i).text += cmd[i + 1] ?? "";
      i++;
      continue;
    }
    if (ch === "'") {
      const j = cmd.indexOf("'", i + 1);
      if (j < 0) return null;
      open(i).text += cmd.slice(i + 1, j);
      i = j;
      continue;
    }
    if (ch === "$" && cmd[i + 1] === "'") {
      let j = i + 2;
      let t = "";
      for (; j < cmd.length && cmd[j] !== "'"; j++) t += cmd[j] === "\\" ? (cmd[++j] ?? "") : cmd[j];
      if (j >= cmd.length) return null;
      open(i).text += t;
      i = j;
      continue;
    }
    if (ch === '"') {
      const word = open(i);
      let j = i + 1;
      for (; j < cmd.length && cmd[j] !== '"'; j++) {
        const c = cmd[j] as string;
        if (c === "\\") {
          const n = cmd[++j] ?? "";
          word.text += n === "\n" ? "" : /[$`"\\]/.test(n) ? n : c + n;
          continue;
        }
        const run = runAt(cmd, j, true);
        if (run === null) return null;
        if (run) {
          word.runs.push(run);
          word.text += cmd.slice(run.start, run.end);
          j = run.end - 1;
        } else word.text += c;
      }
      if (j >= cmd.length) return null;
      i = j;
      continue;
    }
    const run = runAt(cmd, i, false);
    if (run === null) return null;
    if (run) {
      const word = open(i);
      word.runs.push(run);
      word.text += cmd.slice(run.start, run.end);
      i = run.end - 1;
      continue;
    }
    if (ch === "$" && cmd[i + 1] === "{") {
      const j = cmd.indexOf("}", i);
      if (j < 0) return null;
      open(i).text += cmd.slice(i, j + 1);
      i = j;
      continue;
    }
    if (ch === "#" && !w) {
      const nl = cmd.indexOf("\n", i);
      i = (nl < 0 ? cmd.length : nl) - 1;
      continue;
    }
    if (ch === "<" || ch === ">" || (ch === "&" && cmd[i + 1] === ">")) {
      // A descriptor's number before it (`2>`) is part of the operator, not a word.
      if (w && /^\d+$/.test((w as Word).text) && !(w as Word).runs.length) w = null;
      else shut(i);
      REDIRECT.lastIndex = i;
      const op = REDIRECT.exec(cmd)?.[0] ?? ch;
      let j = i + op.length;
      if (op === "<<" || op === "<<-") {
        while (cmd[j] === " " || cmd[j] === "\t") j++;
        const d = delimiterAt(cmd, j);
        if (d) {
          pending.push({ tag: d.tag, quoted: d.quoted, seg: segs.length - 1 });
          j = d.end;
        }
        i = j - 1;
        continue;
      }
      // Duplicating a descriptor (`2>&1`, `>&-`) names no file.
      if ((op === ">&" || op === "<&") && /[\d-]/.test(cmd[j] ?? "")) {
        while (/[\d-]/.test(cmd[j] ?? "")) j++;
      } else target = true;
      i = j - 1;
      continue;
    }
    if (ch === "\n" || ch === ";" || ch === "|" || ch === "&") {
      shut(i);
      if (ch === "|" && cmd[i + 1] !== "|") piped.add(seg());
      if (seg().length) segs.push([]);
      if ((ch === "|" || ch === "&") && (cmd[i + 1] === ch || (ch === "|" && cmd[i + 1] === "&"))) i++;
      if (ch === "\n" && pending.length) i = bodies(i + 1) - 1;
      continue;
    }
    if (ch === "(") {
      shut(i);
      depth++;
      continue;
    }
    if (ch === ")") {
      shut(i);
      if (depth > 0) depth--;
      else if (inRun) return { segs: segs.filter((s) => s.length), piped, heredocs, end: i };
      continue;
    }
    if (/\s/.test(ch)) {
      shut(i);
      continue;
    }
    open(i).text += ch;
  }
  if (inRun) return null;
  shut(cmd.length);
  return { segs: segs.filter((s) => s.length), piped, heredocs, end: cmd.length };
}

/** A simple command's program, the words it's passed (redirections left out), and whether it's Radar. */
function argvOf(seg: Word[]): { prog: string; argv: Word[]; radar: boolean } {
  const ws = seg.filter((x) => !x.target);
  let k = 0;
  while (k < ws.length) {
    const t = (ws[k] as Word).text;
    if (/^[A-Za-z_]\w*=/.test(t) || KEYWORDS.has(t)) k++;
    else if (WRAPPERS.has(t)) {
      k++;
      while (k < ws.length && /^-/.test((ws[k] as Word).text)) k++;
    } else if (t === "timeout") k += /^\d/.test(ws[k + 1]?.text ?? "") ? 2 : 1;
    else break;
  }
  const prog = (ws[k]?.text ?? "").replace(/^.*\//, "");
  if (prog === "radar") return { prog, argv: ws.slice(k + 1), radar: true };
  if (/^(node|bun|deno|tsx)$/.test(prog) && RADAR_ENTRY.test(ws[k + 1]?.text ?? ""))
    return { prog: "radar", argv: ws.slice(k + 2), radar: true };
  return { prog, argv: ws.slice(k + 1), radar: false };
}

/** Whether a simple command runs what it reads on stdin: a shell, `eval`, `xargs`, another language. */
function runsInput(seg: Word[]): boolean {
  const first = (seg.find((x) => !x.target && !/^[A-Za-z_]\w*=/.test(x.text))?.text ?? "").replace(/^.*\//, "");
  const { prog } = argvOf(seg);
  return RUNS_INPUT.test(first) || RUNS_INPUT.test(prog) || INTERPRETER.test(prog);
}

/** The words of `argv` that are text: the value of a prose flag in any program, and what a Radar command declares.
 *  `value`: only what follows the `=` of a `--flag=value` word. */
function textMarks(argv: Word[], radar: boolean): Map<Word, "whole" | "value"> {
  const marks = new Map<Word, "whole" | "value">();
  const prose = (t: string) => t === "-m" || (t.startsWith("--") && PROSE_FLAGS.has(t.slice(2)));
  argv.forEach((a, k) => {
    const eq = /^--([\w-]+)=/.exec(a.text);
    if (eq && PROSE_FLAGS.has(eq[1] as string)) marks.set(a, "value");
    const next = argv[k + 1];
    if (prose(a.text) && next && !next.text.startsWith("--")) marks.set(next, "whole");
  });
  if (radar)
    radarText(argv.map((a) => a.text)).forEach((t, k) => {
      const a = argv[k];
      if (t && a) marks.set(a, /^--[\w-]+=/.test(a.text) ? "value" : "whole");
    });
  return marks;
}

const blank = (s: string) => s.replace(/[^\n]/g, " ");

/** `cmd` with the text it carries blanked, so the policy judges only what runs; `backticks`: some text has backticks
 *  the shell runs. Blanked: each free-text word (a prose flag's value, a Radar command's declared text) down to `'…'`,
 *  keeping the commands inside it; a heredoc's body fed to `cat`, `tee` or Radar. A heredoc fed to another language
 *  keeps its words but loses its `<` and `>`. Never blanked: text whose command's output is piped into something that
 *  runs it (`| bash`, `| xargs`, `>(sh)`), a heredoc fed to a shell or anything else, or one whose unquoted delimiter
 *  lets `$(…)` expand. Every `$(…)` and backtick command is also put on a line of its own after the command it's in.
 *  A command whose quotes don't close is read as written. */
export function readText(cmd: string): { code: string; backticks: boolean } {
  const s = scanFrom(cmd, 0, false);
  if (!s) return { code: cmd, backticks: false };
  let backticks = false;
  const edits: { start: number; end: number; text: string }[] = [];
  const read = new Map<Run, string>();
  const sub = (r: Run): string => {
    if (!read.has(r)) {
      const t = readText(r.inner);
      backticks ||= t.backticks;
      read.set(r, t.code);
    }
    return read.get(r) as string;
  };
  const inner = (r: Run) => r.open + sub(r) + r.close;
  // Whether what a simple command prints reaches a program that runs it (`cat <<'EOF' | bash`, `tee >(sh)`).
  const intoCode = (k: number): boolean => {
    for (let j = k; j < s.segs.length; j++) {
      const seg = s.segs[j] as Word[];
      if (j > k && runsInput(seg)) return true;
      if (seg.some((x) => x.runs.some((r) => r.open === ">(" || r.open === "<("))) return true;
      if (!s.piped.has(seg)) return false;
    }
    return false;
  };
  for (const h of s.heredocs) {
    const body = cmd.slice(h.start, h.end);
    if (!h.quoted && /\$\(|`/.test(body)) continue;
    const fed = argvOf(s.segs[h.seg] ?? []);
    if ((TEXT_READERS.has(fed.prog) || fed.radar) && !intoCode(h.seg)) edits.push({ start: h.start, end: h.end, text: blank(body) });
    else if (INTERPRETER.test(fed.prog)) edits.push({ start: h.start, end: h.end, text: body.replace(/[<>]/g, " ") });
  }
  s.segs.forEach((seg, k) => {
    const { argv, radar } = argvOf(seg);
    const marks = intoCode(k) ? new Map<Word, "whole" | "value">() : textMarks(argv, radar);
    for (const word of seg) {
      const mark = marks.get(word);
      if (!mark) {
        for (const r of word.runs) edits.push({ start: r.start, end: r.end, text: inner(r) });
        continue;
      }
      const prefix = mark === "value" ? (/^--[\w-]+=/.exec(word.text)?.[0] ?? "") : "";
      backticks ||= word.runs.some((r) => r.open === "`");
      const runs = word.runs.map(inner);
      edits.push({ start: word.start, end: word.end, text: prefix + (runs.length ? `"${runs.join(" ")}"` : "'…'") });
    }
    // Each command run inside a word also stands on its own line after the command it's in, so the rules that read
    // a command's words (what it writes, names or sends) read it too.
    const runs = seg.flatMap((x) => x.runs);
    const end = Math.max(...seg.map((x) => x.end));
    if (runs.length) edits.push({ start: end, end, text: `\n${runs.map(sub).join("\n")}\n` });
  });
  let code = "";
  let at = 0;
  for (const e of edits.sort((a, b) => a.start - b.start)) {
    if (e.start < at) continue;
    code += cmd.slice(at, e.start) + e.text;
    at = e.end;
  }
  return { code: code + cmd.slice(at), backticks };
}

/** `cmd` with the text it carries blanked (readText). */
export const withoutText = (cmd: string): string => readText(cmd).code;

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
