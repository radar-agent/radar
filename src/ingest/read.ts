// Reading a transcript or meeting notes file into plain lines of text, whatever it came as: text and Markdown (Google
// Docs downloads, Gemini notes), WebVTT and SRT captions (Meet, Zoom, Teams), Word (.docx) and PDF. Plus whatever the
// file itself says about the meeting (a date in its name, a title in its first heading); the extraction pass fills in
// the rest from the text.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { run } from "../lib/run.ts";

export class IngestError extends Error {
  override name = "IngestError";
}

export type Read = { text: string; format: string; title: string | null; date: string | null };

export const FORMATS = [".txt", ".md", ".markdown", ".vtt", ".srt", ".docx", ".pdf"];

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) =>
    e.startsWith("#x") || e.startsWith("#X")
      ? String.fromCodePoint(Number.parseInt(e.slice(2), 16))
      : e.startsWith("#")
        ? String.fromCodePoint(Number(e.slice(1)))
        : (ENTITIES[e.toLowerCase()] ?? m),
  );

/** Captions to "Speaker: words" lines, consecutive cues from one speaker merged into one line. */
export function captionsToText(raw: string): string {
  const out: { who: string; words: string }[] = [];
  for (const block of raw.replace(/\r/g, "").split(/\n{2,}/)) {
    const lines = block
      .split("\n")
      .filter((l) => l.trim() && !/^(WEBVTT|NOTE|STYLE|REGION)\b/.test(l) && !/-->/.test(l) && !/^\d+$/.test(l.trim()));
    if (!lines.length) continue;
    let text = lines.join(" ");
    let who = "";
    const v = /<v(?:\.[\w.]+)?\s+([^>]+)>/.exec(text);
    if (v) who = (v[1] as string).trim();
    text = text.replace(/<[^>]+>/g, "").trim();
    const named = /^([A-Z][\w.'’-]*(?:\s+[A-Z][\w.'’-]*){0,3}):\s+(.*)$/.exec(text);
    if (!who && named) {
      who = named[1] as string;
      text = named[2] as string;
    }
    const last = out.at(-1);
    if (last && last.who === who) last.words += ` ${text}`;
    else out.push({ who, words: text });
  }
  return out.map((c) => (c.who ? `${c.who}: ${c.words}` : c.words)).join("\n");
}

/** A .docx's paragraphs, from its document.xml (a .docx is a zip). */
function docxText(path: string): string {
  const r = run("unzip", ["-p", path, "word/document.xml"], { timeoutMs: 60_000 });
  if (!r.ok || !r.stdout.includes("<w:"))
    throw new IngestError(
      `couldn't read ${basename(path)} as a Word document${r.stderr.trim() ? `: ${r.stderr.trim().split("\n")[0]}` : ""}`,
    );
  return decode(
    r.stdout
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<w:br\/>|<\/w:p>/g, "\n")
      .replace(/<[^>]+>/g, ""),
  );
}

function pdfText(path: string): string {
  const r = run("pdftotext", ["-layout", path, "-"], { timeoutMs: 120_000 });
  if (r.ok) return r.stdout;
  if (/ENOENT|not found/i.test(r.stderr))
    throw new IngestError("reading PDFs needs pdftotext (brew install poppler, or apt install poppler-utils)");
  throw new IngestError(`couldn't read ${basename(path)}: ${r.stderr.trim().split("\n")[0]}`);
}

/** A date written in a file's name (2026-11-26, 2026_11_26, 20261126, 2026/11/26), as YYYY-MM-DD. */
export function dateIn(s: string): string | null {
  const m = /(20\d\d)[-_/.]?(0[1-9]|1[0-2])[-_/.]?(0[1-9]|[12]\d|3[01])(?!\d)/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

export function readText(raw: string, name: string): Read {
  const ext = extname(name).toLowerCase();
  const text = (ext === ".vtt" || ext === ".srt" ? captionsToText(raw) : raw)
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const heading = /^\s*#{1,3}\s+(.+)$/m.exec(text)?.[1]?.trim() ?? null;
  const stem = basename(name, extname(name)).replace(/[_]+/g, " ").trim();
  return { text, format: ext.slice(1) || "txt", title: heading ?? (stem && stem !== "-" ? stem : null), date: dateIn(name) };
}

export function readFile(path: string): Read {
  const ext = extname(path).toLowerCase();
  if (ext && !FORMATS.includes(ext)) throw new IngestError(`Radar reads ${FORMATS.join(", ")} files; ${basename(path)} is ${ext}`);
  if (ext === ".docx") return { ...readText(docxText(path), path), format: "docx" };
  if (ext === ".pdf") return { ...readText(pdfText(path), path), format: "pdf" };
  return readText(readFileSync(path, "utf8"), path);
}

/** What makes two copies of a transcript the same: their words, ignoring whitespace and case. */
export const contentHash = (text: string) =>
  createHash("sha256").update(text.replace(/\s+/g, " ").trim().toLowerCase()).digest("hex").slice(0, 32);
