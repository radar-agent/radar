// A small markdown renderer: enough for documents and decks (headings, paragraphs, emphasis, code, links, images,
// lists, tables, quotes, rules), with no dependencies. Raw HTML in the source is escaped, never passed through: content
// carries meaning, the style carries looks, so a model can't smuggle inline styles into an on-brand document.

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const safeUrl = (u: string) => (/^(https?:|mailto:|#|\/|\.{0,2}\/|[\w./-]+$)/i.test(u.trim()) ? u.trim() : "#");

/** Inline markdown: code spans first (their content stays literal), then images, links, bold, italic, strike. */
export function inline(text: string): string {
  const codes: string[] = [];
  let s = text.replace(/`([^`]+)`/g, (_, c: string) => {
    codes.push(`<code>${esc(c)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = esc(s);
  s = s.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g,
    (_, alt: string, url: string) => `<img src="${safeUrl(url)}" alt="${alt}">`,
  );
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => `<a href="${safeUrl(url)}">${label}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a?: string, b?: string) => `<strong>${a ?? b}</strong>`);
  s = s.replace(
    /(^|[^*\w])\*([^*\n]+)\*(?!\*)|(^|[^_\w])_([^_\n]+)_(?!\w)/g,
    (_, p1?: string, a?: string, p2?: string, b?: string) => `${p1 ?? p2 ?? ""}<em>${a ?? b}</em>`,
  );
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codes[Number(i)] as string);
}

type ListItem = { indent: number; ordered: boolean; text: string };

export function markdown(src: string): string {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;
  const para: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" ").trim())}</p>`);
    para.length = 0;
  };
  while (i < lines.length) {
    const line = lines[i] as string;
    const fence = /^(\s*)(```|~~~)\s*([\w+-]*)/.exec(line);
    if (fence) {
      flush();
      const close = fence[2] as string;
      const lang = fence[3] ?? "";
      const body: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] as string).trimStart().startsWith(close)) body.push(lines[i++] as string);
      i++;
      out.push(`<pre><code${lang ? ` class="language-${esc(lang)}"` : ""}>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (h) {
      flush();
      const level = (h[1] as string).length;
      const text = h[2] as string;
      const id = text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      out.push(`<h${level} id="${id}">${inline(text)}</h${level}>`);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push("<hr>");
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] as string)) body.push((lines[i++] as string).replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${markdown(body.join("\n"))}</blockquote>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? "")) {
      flush();
      const cells = (l: string) =>
        l
          .trim()
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((c) => c.trim());
      const head = cells(line);
      const aligns = cells(lines[i + 1] as string).map((c) =>
        c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "",
      );
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] as string)) rows.push(cells(lines[i++] as string));
      const td = (tag: string, c: string, k: number) =>
        `<${tag}${aligns[k] ? ` style="text-align:${aligns[k]}"` : ""}>${inline(c)}</${tag}>`;
      out.push(
        `<div class="table"><table><thead><tr>${head.map((c, k) => td("th", c, k)).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, k) => td("td", c, k)).join("")}</tr>`).join("")}</tbody></table></div>`,
      );
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      const items: ListItem[] = [];
      while (i < lines.length) {
        const l = lines[i] as string;
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(l);
        if (m) items.push({ indent: (m[1] as string).length, ordered: /\d/.test(m[2] as string), text: m[3] as string });
        else if (/^\s{2,}\S/.test(l) && items.length) (items.at(-1) as ListItem).text += ` ${l.trim()}`;
        else break;
        i++;
      }
      out.push(renderList(items));
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return out.join("\n");
}

function renderList(items: ListItem[]): string {
  const render = (start: number, indent: number): [string, number] => {
    const ordered = (items[start] as ListItem).ordered;
    let html = ordered ? "<ol>" : "<ul>";
    let k = start;
    while (k < items.length && (items[k] as ListItem).indent >= indent) {
      const it = items[k] as ListItem;
      if (it.indent > indent) {
        const [sub, next] = render(k, it.indent);
        html = html.replace(/<\/li>$/, `${sub}</li>`);
        k = next;
        continue;
      }
      const task = /^\[([ xX])\]\s+(.*)$/.exec(it.text);
      html += task
        ? `<li class="task"><input type="checkbox" disabled${task[1] !== " " ? " checked" : ""}> ${inline(task[2] as string)}</li>`
        : `<li>${inline(it.text)}</li>`;
      k++;
    }
    return [`${html}${ordered ? "</ol>" : "</ul>"}`, k];
  };
  return render(0, (items[0] as ListItem).indent)[0];
}

export type LintIssue = { line: number; what: string };

/** Things that don't belong in content: raw HTML (escaped anyway), inline styles, hard-coded colours and fonts. */
export function lintContent(src: string): LintIssue[] {
  const issues: LintIssue[] = [];
  let inFence = false;
  src.split("\n").forEach((l, k) => {
    if (/^\s*(```|~~~)/.test(l)) inFence = !inFence;
    if (inFence) return;
    if (/<\/?(div|span|font|style|script|table|br|center)\b/i.test(l))
      issues.push({ line: k + 1, what: "raw HTML: write markdown; the style handles layout" });
    if (/style\s*=/i.test(l)) issues.push({ line: k + 1, what: "inline style: looks come from the style's tokens" });
    if (/(^|[^\w&])#[0-9a-f]{3}([0-9a-f]{3})?\b/i.test(l) && !/^\s*#/.test(l)) issues.push({ line: k + 1, what: "hard-coded colour" });
    if (/font-family|font-size/i.test(l)) issues.push({ line: k + 1, what: "hard-coded font" });
  });
  return issues;
}
