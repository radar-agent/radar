// Rendering content in a style: a document (one readable page) or a deck (slides split on `---`), each a single
// self-contained HTML file whose looks come only from the style's tokens. Code, not a model.
import type { Home } from "../lib/home.ts";
import { checkStyle, loadTokens, toCss } from "../styles/tokens.ts";
import { inline, type LintIssue, lintContent, markdown } from "./markdown.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
body{margin:0;background:var(--color-background);color:var(--color-text);font-family:var(--font-body);font-size:var(--size-base);font-weight:var(--weight-body,400);line-height:var(--line-height,1.6)}
h1,h2,h3,h4{color:var(--color-heading,inherit);font-family:var(--font-heading,var(--font-body));font-weight:var(--weight-heading,650);line-height:1.25;margin:1.6em 0 .5em}
h1{font-size:var(--size-h1)}h2{font-size:var(--size-h2)}h3{font-size:var(--size-h3)}
p,ul,ol,blockquote,pre,.table{margin:0 0 var(--space-block,1rem)}
a{color:var(--color-accent)}
code{font-family:var(--font-mono);font-size:.9em;background:var(--color-code-bg,var(--color-surface));padding:.1em .35em;border-radius:var(--radius-base,4px)}
pre{background:var(--color-code-bg,var(--color-surface));padding:1rem;border-radius:var(--radius-base,6px);overflow-x:auto}
pre code{background:none;padding:0}
blockquote{border-left:3px solid var(--color-accent);margin-left:0;padding:.2rem 1rem;color:var(--color-muted)}
hr{border:0;border-top:1px solid var(--color-border);margin:2rem 0}
.table{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid var(--color-border);padding:.45rem .6rem;text-align:left}th{font-weight:var(--weight-heading,650)}
img{max-width:100%}
li.task{list-style:none}
`;

const DOC_CSS = `
main{max-width:var(--width-content,46rem);margin:0 auto;padding:var(--space-page,2.5rem) 1rem}
main>h1:first-child{margin-top:0}
.meta{color:var(--color-muted);font-size:var(--size-small)}
@media print{main{max-width:none;padding:0}}
`;

const DECK_CSS = `
html,body{height:100%;overflow:hidden}
.deck{position:relative;width:100vw;height:100vh}
section.slide{position:absolute;inset:0;display:none;flex-direction:column;justify-content:center;padding:6vh 8vw;overflow:auto}
section.slide.active{display:flex}
section.slide h1{font-size:var(--size-slide-title,3rem);margin:0 0 .4em}
section.slide.title{background:var(--color-accent);color:var(--color-accent-text,#fff)}
section.slide.title a{color:inherit}
.counter{position:fixed;right:1.2rem;bottom:1rem;color:var(--color-muted);font-size:var(--size-small)}
@media print{html,body{height:auto;overflow:visible}section.slide{position:relative;display:flex;height:100vh;page-break-after:always}.counter{display:none}}
`;

const DECK_JS = `
const s=[...document.querySelectorAll('section.slide')];let i=Math.max(0,Math.min(s.length-1,(parseInt(location.hash.slice(1))||1)-1));
const c=document.querySelector('.counter');
function show(n){i=Math.max(0,Math.min(s.length-1,n));s.forEach((x,k)=>x.classList.toggle('active',k===i));c.textContent=(i+1)+' / '+s.length;history.replaceState(null,'','#'+(i+1))}
addEventListener('keydown',e=>{if(['ArrowRight','PageDown',' '].includes(e.key))show(i+1);if(['ArrowLeft','PageUp'].includes(e.key))show(i-1);if(e.key==='Home')show(0);if(e.key==='End')show(s.length-1)});
addEventListener('click',e=>{if(!e.target.closest('a'))show(e.clientX>innerWidth/3?i+1:i-1)});show(i);
`;

export type Rendered = { html: string; issues: LintIssue[]; title: string };

const titleOf = (md: string) => /^#\s+(.+)$/m.exec(md)?.[1]?.trim() ?? "Untitled";

function page(title: string, css: string, body: string, script = ""): string {
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">\n<title>${esc(title)}</title>\n<style>\n${css}</style></head>\n<body>\n${body}\n${script ? `<script>${script}</script>` : ""}</body></html>\n`;
}

export function render(home: Home, md: string, o: { style?: string; as?: "doc" | "slides"; meta?: string } = {}): Rendered {
  const tokens = loadTokens(home, o.style ?? "radar");
  checkStyle(tokens);
  const issues = lintContent(md);
  const title = titleOf(md);
  const css = toCss(tokens) + BASE_CSS;
  if ((o.as ?? "doc") === "doc") {
    const body = `<main>${o.meta ? `<p class="meta">${inline(o.meta)}</p>` : ""}\n${markdown(md)}</main>`;
    return { html: page(title, css + DOC_CSS, body), issues, title };
  }
  const slides = md
    .split(/\n-{3,}\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const body = `<div class="deck">${slides
    .map((s, k) => `<section class="slide${k === 0 ? " title" : ""}">${markdown(s)}</section>`)
    .join("\n")}</div><div class="counter"></div>`;
  return { html: page(title, css + DECK_CSS, body, DECK_JS), issues, title };
}
