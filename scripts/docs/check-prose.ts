// `node scripts/docs/check-prose.ts [<page.mdx> …] [--summary]`: the sentences in the docs that are hard to read, by the
// rules in .claude/skills/writing-docs/SKILL.md ("Sentences and punctuation"). It lists sentences over 25 words,
// semicolons, more than one colon in a sentence, and long asides in parentheses. Prose only: code blocks, tables,
// headings, components and front matter (but its description) are skipped. A report, not a gate: it exits 0.
// No page named: every page in docs/site/. `--summary` prints one line per page, worst first.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const SITE = join(ROOT, "docs", "site");
const LONG = 25;
const ASIDE = 12;

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".mdx") ? [join(dir, e.name)] : [],
  );

type Finding = { line: number; why: string; text: string };

/** The page's prose, line by line, with markup that isn't words taken out. */
function proseLines(text: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  const lines = text.split("\n");
  let fence = false;
  let front = false;
  let jsx = 0;
  lines.forEach((raw, i) => {
    const l = raw.trim();
    if (i === 0 && l === "---") {
      front = true;
      return;
    }
    if (front) {
      if (l === "---") front = false;
      else if (l.startsWith("description:")) out.push({ line: i + 1, text: l.slice(12).trim().replace(/^"|"$/g, "") });
      return;
    }
    if (l.startsWith("```")) {
      fence = !fence;
      return;
    }
    if (fence || !l || l.startsWith("|") || l.startsWith("#") || l.startsWith("import ")) return;
    // A component that spans lines (an open tag without its end) is skipped until it closes; its text is a caption.
    // HTML's void tags (`<img>`, `<br>`) never close.
    if (jsx || /^<[A-Za-z/]/.test(l)) {
      const closes = /\/>\s*$|<\/[A-Za-z][\w.]*>\s*$/.test(l) || /^<(img|br|hr|source|meta|input)\b/i.test(l);
      if (/^<[A-Za-z]/.test(l) && !closes) jsx++;
      else if (/^<\//.test(l) || /\/>\s*$/.test(l)) jsx = Math.max(0, jsx - (/^<[A-Za-z]/.test(l) ? 0 : 1));
      return;
    }
    out.push({ line: i + 1, text: l.replace(/^([-*]|\d+\.)\s+/, "").replace(/^>\s*/, "") });
  });
  return out;
}

/** Markdown reduced to the words a reader reads: links to their text, code spans to a single word. */
const words = (s: string) =>
  s
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`[^`]*`/g, "CODE")
    .replace(/\*\*?/g, "");

/** Sentences in a line: split after . ! ? before a space and a capital, a quote or a code span. */
const sentences = (s: string) =>
  words(s)
    .split(/(?<=[.!?])\s+(?=[A-Z"“`(])/)
    .map((x) => x.trim())
    .filter(Boolean);

export function check(text: string): Finding[] {
  const out: Finding[] = [];
  for (const { line, text: l } of proseLines(text))
    for (const s of sentences(l)) {
      const n = s.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
      const why: string[] = [];
      if (n > LONG) why.push(`${n} words`);
      if (s.includes(";")) why.push("semicolon");
      if ((s.match(/:\s/g) ?? []).length > 1) why.push("colons");
      for (const p of s.match(/\(([^()]*)\)/g) ?? []) if (p.split(/\s+/).length > ASIDE) why.push("long aside");
      if (why.length) out.push({ line, why: [...new Set(why)].join(", "), text: s.length > 160 ? `${s.slice(0, 157)}…` : s });
    }
  return out;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const summary = args.includes("--summary");
  const named = args.filter((a) => !a.startsWith("--"));
  const pages = named.length
    ? named.map((p) => join(process.cwd(), p))
    : walk(SITE).filter((p) => !p.includes(`${join("site", "reference")}`));
  const rows = pages.map((p) => {
    const text = readFileSync(p, "utf8");
    const prose = proseLines(text).flatMap((x) => sentences(x.text)).length;
    return { page: relative(ROOT, p), found: check(text), prose };
  });
  if (summary) {
    for (const r of rows.sort((a, b) => b.found.length / (b.prose || 1) - a.found.length / (a.prose || 1)))
      console.log(`${String(r.found.length).padStart(4)} of ${String(r.prose).padStart(4)} sentences  ${r.page}`);
    const all = rows.reduce((n, r) => n + r.found.length, 0);
    const total = rows.reduce((n, r) => n + r.prose, 0);
    console.log(`check-prose: ${all} of ${total} sentences to look at, in ${rows.length} pages`);
  } else
    for (const r of rows) {
      if (!r.found.length) continue;
      console.log(`\n${r.page}`);
      for (const f of r.found) console.log(`  ${f.line}: [${f.why}] ${f.text}`);
    }
}
