// A file's structure, for edits plain text can't make: a Doc's outline with each element's index range and style (what
// Docs API requests address), any Doc, Sheet or deck as the API's JSON, and any batch of the API's own requests.
import { writeFileSync } from "node:fs";
import { type Action, flagOf, ServiceError, textFrom } from "../service.ts";
import { DOCS, gapi, SHEETS, SLIDES } from "./api.ts";
import type { Vault } from "./auth.ts";
import { type DriveFile, GDOC, GSHEET, GSLIDES, resolveFile } from "./drive.ts";

type TextStyle = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  fontSize?: { magnitude?: number };
  weightedFontFamily?: { fontFamily?: string };
};
type Run = {
  startIndex?: number;
  endIndex?: number;
  textRun?: { content?: string; textStyle?: TextStyle };
  inlineObjectElement?: { inlineObjectId?: string };
};
type Para = {
  elements?: Run[];
  paragraphStyle?: {
    namedStyleType?: string;
    alignment?: string;
    spaceAbove?: { magnitude?: number };
    spaceBelow?: { magnitude?: number };
  };
  bullet?: unknown;
  positionedObjectIds?: string[];
};
type Element = {
  startIndex?: number;
  endIndex?: number;
  paragraph?: Para;
  table?: { rows?: number; columns?: number; tableRows?: { tableCells?: { content?: Element[] }[] }[] };
  sectionBreak?: unknown;
};
type Segment = { content?: Element[] };
type Doc = {
  title: string;
  documentId: string;
  body?: Segment;
  headers?: Record<string, Segment>;
  footers?: Record<string, Segment>;
  documentStyle?: {
    pageSize?: { width?: { magnitude?: number }; height?: { magnitude?: number } };
    marginTop?: { magnitude?: number };
    marginLeft?: { magnitude?: number };
  };
  inlineObjects?: Record<string, unknown>;
  positionedObjects?: Record<string, unknown>;
};

const short = (s: string, n = 80) => {
  const t = s.replace(/\n$/, "").replace(/\n/g, "⏎");
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const styleOf = (s?: TextStyle) =>
  [
    s?.bold ? "bold" : "",
    s?.italic ? "italic" : "",
    s?.underline ? "underline" : "",
    s?.fontSize?.magnitude ? `${s.fontSize.magnitude}pt` : "",
    s?.weightedFontFamily?.fontFamily ?? "",
  ]
    .filter(Boolean)
    .join(" ");
const textOf = (els: Element[] = []): string =>
  els.map((e) => (e.paragraph?.elements ?? []).map((r) => r.textRun?.content ?? "").join("") + (e.table ? "[table]" : "")).join("");

/** Each element of a segment on a line: its index range, its kind and style, and its text (runs styled differently
 *  from the paragraph listed under it). */
function outlineOf(els: Element[] = [], indent = ""): string[] {
  const out: string[] = [];
  for (const e of els) {
    const at = `${indent}[${e.startIndex ?? 0}-${e.endIndex ?? 0}]`;
    if (e.paragraph) {
      const p = e.paragraph;
      const ps = p.paragraphStyle;
      const kind = [
        ps?.namedStyleType ?? "",
        p.bullet ? "bullet" : "",
        ps?.alignment && ps.alignment !== "START" ? ps.alignment.toLowerCase() : "",
        ps?.spaceAbove?.magnitude ? `above ${ps.spaceAbove.magnitude}pt` : "",
        ps?.spaceBelow?.magnitude ? `below ${ps.spaceBelow.magnitude}pt` : "",
        p.positionedObjectIds?.length ? `anchors ${p.positionedObjectIds.join(",")}` : "",
      ]
        .filter(Boolean)
        .join(", ");
      const runs = p.elements ?? [];
      const text = runs
        .map((r) => r.textRun?.content ?? (r.inlineObjectElement ? `[image ${r.inlineObjectElement.inlineObjectId}]` : ""))
        .join("");
      out.push(`${at} ${kind}: ${short(text) || "(empty)"}`);
      const styled = runs.filter((r) => styleOf(r.textRun?.textStyle));
      if (styled.length > 1 || (styled.length === 1 && runs.length > 1))
        for (const r of styled)
          out.push(`${indent}    [${r.startIndex}-${r.endIndex}] ${styleOf(r.textRun?.textStyle)}: ${short(r.textRun?.content ?? "", 40)}`);
      else if (styled.length === 1) out[out.length - 1] += `  (${styleOf(styled[0]?.textRun?.textStyle)})`;
    } else if (e.table) {
      out.push(`${at} table ${e.table.rows}×${e.table.columns}`);
      (e.table.tableRows ?? []).forEach((row, ri) => {
        (row.tableCells ?? []).forEach((cell, ci) => {
          out.push(`${indent}  cell ${ri + 1},${ci + 1}:`);
          out.push(...outlineOf(cell.content, `${indent}    `));
        });
      });
    } else if (e.sectionBreak) out.push(`${at} section break`);
  }
  return out;
}

/** A Doc's outline: page setup, headers and footers, then the body, each element with the index range a Docs API
 *  request uses to address it. */
export async function docOutline(v: Vault, id: string): Promise<string> {
  const d = await gapi<Doc>(v, "Google Docs", `${DOCS}/${encodeURIComponent(id)}`);
  const ds = d.documentStyle;
  const pt = (x?: { magnitude?: number }) => x?.magnitude ?? "?";
  const segments = (name: string, m?: Record<string, Segment>) =>
    Object.entries(m ?? {}).map(([sid, s]) => `${name} ${sid} (segmentId for its requests): ${short(textOf(s.content), 120) || "(empty)"}`);
  return [
    `${d.title}: https://docs.google.com/document/d/${d.documentId}/edit`,
    `page ${pt(ds?.pageSize?.width)}×${pt(ds?.pageSize?.height)}pt, margins top ${pt(ds?.marginTop)} left ${pt(ds?.marginLeft)}`,
    ...segments("header", d.headers),
    ...segments("footer", d.footers),
    ...(Object.keys(d.inlineObjects ?? {}).length ? [`images inline: ${Object.keys(d.inlineObjects ?? {}).join(", ")}`] : []),
    ...(Object.keys(d.positionedObjects ?? {}).length ? [`objects positioned: ${Object.keys(d.positionedObjects ?? {}).join(", ")}`] : []),
    "",
    "body:",
    ...outlineOf(d.body?.content),
  ].join("\n");
}

/** Where a file's own API lives, by what it is. */
function apiOf(f: DriveFile): { what: string; url: string } {
  const id = encodeURIComponent(f.id);
  if (f.mimeType === GDOC) return { what: "Google Docs", url: `${DOCS}/${id}` };
  if (f.mimeType === GSHEET) return { what: "Google Sheets", url: `${SHEETS}/${id}` };
  if (f.mimeType === GSLIDES) return { what: "Google Slides", url: `${SLIDES}/${id}` };
  throw new ServiceError(`${f.name} isn't a Google Doc, Sheet or deck (it's ${f.mimeType}): radar google copy it first`);
}

export const structureActions: Action[] = [
  {
    verb: "outline",
    access: "read",
    help: "radar google outline <doc>         a Doc's structure: headers, footers, tables, styles, and each element's index range (for radar google batch)",
    async run(c, a) {
      const f = await resolveFile(c, a.pos.join(" "), "doc");
      if (f.mimeType !== GDOC) throw new ServiceError(`${f.name} isn't a Google Doc (it's ${f.mimeType}): radar google copy it first`);
      return docOutline(c, f.id);
    },
  },
  {
    verb: "json",
    access: "read",
    help: 'radar google json <doc|sheet|deck> [--fields "<mask>"] [--out <path>]   the file as its API returns it (every style and object)',
    async run(c, a) {
      const f = await resolveFile(c, a.pos.join(" "));
      const api = apiOf(f);
      const j = await gapi(c, api.what, api.url, { query: { fields: flagOf(a, "fields") } });
      const text = JSON.stringify(j, null, 2);
      const out = flagOf(a, "out");
      if (!out) return text;
      writeFileSync(out, text);
      return `wrote ${out} (${text.length} bytes)`;
    },
  },
  {
    verb: "batch",
    access: "write",
    help: [
      "radar google batch <doc|sheet|deck> --requests <json file|->   send the API's own batchUpdate requests: styles, tables, images, layout",
      "                                   (a JSON array of requests, or {requests: […]}; read indexes from radar google outline or json first)",
    ],
    async run(c, a) {
      const f = await resolveFile(c, a.pos.join(" "));
      const api = apiOf(f);
      let parsed: unknown;
      try {
        parsed = JSON.parse(textFrom(a, "requests"));
      } catch (e) {
        throw new ServiceError(`--requests isn't JSON: ${(e as Error).message}`);
      }
      const requests = Array.isArray(parsed) ? parsed : (parsed as { requests?: unknown })?.requests;
      if (!Array.isArray(requests) || !requests.length) throw new ServiceError("--requests: a JSON array of requests, or {requests: […]}");
      const r = await gapi<{ replies?: unknown[] }>(c, api.what, `${api.url}:batchUpdate`, { body: { requests } });
      const replies = (r.replies ?? []).filter((x) => x && Object.keys(x as object).length);
      return `${f.name}: ${requests.length} request${requests.length === 1 ? "" : "s"} applied${replies.length ? `\n${JSON.stringify(replies)}` : ""}\n${f.webViewLink ?? f.id}`;
    },
  },
];
