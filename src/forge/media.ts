// Screenshots and recordings in what Radar sends a forge. An agent writes ordinary markdown that points at a file on
// this machine (`![The empty state](/tmp/shots/empty.png)`). Before the text goes out, each such file is checked (its
// bytes are an image or a video, under the size cap), hosted on the PR's repo by its forge (`Forge.attach`), and its
// link rewritten to where it now lives. Links to URLs, and to files that aren't media by name, are left as written.
// Only files whose bytes are media leave the machine, so a link can't carry anything else out.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join, resolve } from "node:path";
import type { Forge } from "./forge.ts";

/** The branch a forge keeps Radar's uploads on, one commit per file, apart from every PR's own commits. */
export const MEDIA_BRANCH = "radar-media";
/** The message of each upload's commit: `[skip ci]` keeps CI from building a branch that holds only pictures. */
export const MEDIA_COMMIT = "chore: screenshot or recording for a pull request [skip ci]";
/** The largest file Radar uploads. Each one stays in the repo's history, which every full clone downloads. */
export const MEDIA_MAX_BYTES = 25 * 2 ** 20;

const IMAGE = ["png", "jpg", "jpeg", "gif", "webp"];
const VIDEO = ["mp4", "mov", "webm"];

export type MediaKind = "image" | "video";

export class MediaError extends Error {
  override name = "MediaError";
}

/** What a file is, from its first bytes: the extension it's hosted under and whether it's a picture or a video. */
export function sniff(b: Buffer): { ext: string; kind: MediaKind } | null {
  const at = (i: number, s: string) => b.length >= i + s.length && b.toString("latin1", i, i + s.length) === s;
  if (at(0, "\x89PNG\r\n\x1a\n")) return { ext: "png", kind: "image" };
  if (at(0, "\xff\xd8\xff")) return { ext: "jpg", kind: "image" };
  if (at(0, "GIF87a") || at(0, "GIF89a")) return { ext: "gif", kind: "image" };
  if (at(0, "RIFF") && at(8, "WEBP")) return { ext: "webp", kind: "image" };
  if (at(4, "ftyp")) return { ext: at(8, "qt  ") ? "mov" : "mp4", kind: "video" };
  if (at(0, "\x1a\x45\xdf\xa3")) return { ext: "webm", kind: "video" };
  return null;
}

/** One link to a local media file: where it sits in the text, how it was written, and the file it names. */
export type MediaRef = { start: number; end: number; image: boolean; label: string; path: string };

/** Markdown links and images: `[label](target "title")` and `![alt](<target with spaces>)`. */
const LINK = /(!?)\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^\s)]+)(?:\s+"[^"\n]*")?\s*\)/g;
/** Code, where a link is an example and not a link: fenced blocks and inline spans. */
const CODE = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\S\n]*$|`[^`\n]+`/gm;

const isMediaName = (p: string) => [...IMAGE, ...VIDEO].includes(extname(p).slice(1).toLowerCase());

/** The file a link's target names, when it's a local media file by name (else null). Relative targets resolve against
 *  `base`; `~/` is the home folder; `file://` URLs are files. */
function localTarget(raw: string, base: string): string | null {
  let t = raw.startsWith("<") ? raw.slice(1, -1) : raw;
  if (/^file:\/\//i.test(t)) {
    try {
      t = decodeURIComponent(new URL(t).pathname);
    } catch {
      return null;
    }
  } else if (/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(t)) return null;
  t = t.replace(/[?#].*$/, "");
  if (!isMediaName(t)) return null;
  if (t === "~" || t.startsWith("~/")) t = join(homedir(), t.slice(1));
  return isAbsolute(t) ? t : resolve(base, t);
}

/** The links in `text` to local media files, in order, outside code. */
export function mediaRefs(text: string, base: string): MediaRef[] {
  const code: [number, number][] = [...text.matchAll(CODE)].map((m) => [m.index, m.index + m[0].length]);
  const inCode = (i: number) => code.some(([a, b]) => i >= a && i < b);
  const out: MediaRef[] = [];
  for (const m of text.matchAll(LINK)) {
    if (inCode(m.index)) continue;
    const path = localTarget(m[3] as string, base);
    if (path) out.push({ start: m.index, end: m.index + m[0].length, image: m[1] === "!", label: m[2] as string, path });
  }
  return out;
}

type Loaded = { bytes: Buffer; ext: string; kind: MediaKind; hash: string };

/** Reads and checks one file. Throws with why it can't go out. */
function load(path: string): Loaded {
  if (!existsSync(path) || !statSync(path).isFile()) throw new MediaError(`${path}: no such file`);
  const size = statSync(path).size;
  if (size > MEDIA_MAX_BYTES)
    throw new MediaError(
      `${path} is ${(size / 2 ** 20).toFixed(1)} MiB, over the ${MEDIA_MAX_BYTES / 2 ** 20} MiB Radar uploads: crop it, lower the resolution or frame rate, or shorten the recording`,
    );
  const bytes = readFileSync(path);
  const what = sniff(bytes);
  if (!what) throw new MediaError(`${path} isn't an image (PNG, JPEG, GIF, WebP) or a video (MP4, MOV, WebM) by its contents`);
  return { bytes, ...what, hash: createHash("sha256").update(bytes).digest("hex").slice(0, 16) };
}

/** Every local media file `text` links to, loaded and checked. Throws once, listing every file that can't go out. */
function loadAll(refs: MediaRef[]): Map<string, Loaded> {
  const out = new Map<string, Loaded>();
  const problems: string[] = [];
  for (const r of refs) {
    if (out.has(r.path)) continue;
    try {
      out.set(r.path, load(r.path));
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  if (problems.length) throw new MediaError(`not sent: ${[...new Set(problems)].join("; ")}`);
  return out;
}

/** Why the media `text` links to can't go out, or null when it all can (or there's none). */
export function mediaProblem(text: string, base: string): string | null {
  try {
    loadAll(mediaRefs(text, base));
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** A link target as markdown writes it: in angle brackets when it has spaces or parentheses. */
const target = (s: string) => (/[\s()]/.test(s) ? `<${s}>` : s);

function rewrite(text: string, refs: MediaRef[], to: (r: MediaRef) => string): string {
  let out = text;
  for (const r of [...refs].reverse()) out = out.slice(0, r.start) + to(r) + out.slice(r.end);
  return out;
}

/** `text` with each local media file copied into `dir` (by its content's hash) and its link pointing at the copy, so a
 *  draft that waits on the person still has its pictures when it goes out, whatever happened to the originals. */
export function stageMedia(text: string, base: string, dir: string): string {
  const refs = mediaRefs(text, base);
  if (!refs.length) return text;
  const files = loadAll(refs);
  mkdirSync(dir, { recursive: true });
  return rewrite(text, refs, (r) => {
    const f = files.get(r.path) as Loaded;
    const copy = join(dir, `${f.hash}.${f.ext}`);
    if (!existsSync(copy)) copyFileSync(r.path, copy);
    return `${r.image ? "!" : ""}[${r.label}](${target(copy)})`;
  });
}

/** `text` with each local media file it links to taken out for sending to another machine: the links point at bare
 *  names (`<hash>.<ext>`), which resolve once the files are written beside the text there. Checked as for sending to a
 *  forge (only media, under the size cap); throws when any can't go. */
export function packMedia(text: string, base: string): { text: string; files: { name: string; bytes: Buffer }[] } {
  const refs = mediaRefs(text, base);
  if (!refs.length) return { text, files: [] };
  const loaded = loadAll(refs);
  const files = new Map<string, Buffer>();
  for (const f of loaded.values()) files.set(`${f.hash}.${f.ext}`, f.bytes);
  const out = rewrite(text, refs, (r) => {
    const f = loaded.get(r.path) as Loaded;
    return `${r.image ? "!" : ""}[${r.label}](${f.hash}.${f.ext})`;
  });
  return { text: out, files: [...files].map(([name, bytes]) => ({ name, bytes })) };
}

/** A name `packMedia` gives a file: its content's hash and a media extension, nothing that could name a path. */
export const isPackedName = (name: string) => /^[0-9a-f]{16}\.[a-z0-9]{2,4}$/.test(name) && isMediaName(name);

/** `text` with its local media hosted on `repo` by the forge and linked from there: a picture as an image, a video as a
 *  link (forges play only their own uploads inline). Nothing is uploaded unless every file can go out. */
export function attachMedia(forge: Pick<Forge, "attach">, repo: { owner: string; name: string }, text: string, base: string): string {
  const refs = mediaRefs(text, base);
  if (!refs.length) return text;
  const files = loadAll(refs);
  const urls = new Map<string, string>();
  for (const f of files.values()) {
    const name = `${f.hash}.${f.ext}`;
    if (!urls.has(f.hash)) urls.set(f.hash, forge.attach(repo, { name, bytes: f.bytes }));
  }
  return rewrite(text, refs, (r) => {
    const f = files.get(r.path) as Loaded;
    const url = urls.get(f.hash) as string;
    if (f.kind === "video" && r.image) return `[▶ ${r.label.trim() || "Recording"}](${url})`;
    return `${r.image ? "!" : ""}[${r.label}](${url})`;
  });
}
