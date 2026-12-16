// Drive: finding the person's files (by words, by name, recent, templates), reading them as text, and organising them
// (copy, move, rename, folders, trash, upload, export). Sharing emails other people, so it's a send the person approves.

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { type Action, flagOf, needFlag, ServiceError } from "../service.ts";
import { DRIVE, gapi } from "./api.ts";
import { GoogleError, type Vault } from "./auth.ts";

export type DriveFile = {
  id: string;
  name: string;
  modifiedTime: string;
  mimeType: string;
  webViewLink?: string;
  owners?: { displayName?: string; emailAddress?: string }[];
  parents?: string[];
  size?: string;
};

export const GDOC = "application/vnd.google-apps.document";
export const GSHEET = "application/vnd.google-apps.spreadsheet";
export const GSLIDES = "application/vnd.google-apps.presentation";
export const GFOLDER = "application/vnd.google-apps.folder";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** What a file is, in a word, and the MIME types each word covers (a .docx counts as a doc). */
const TYPES: Record<string, string[]> = {
  doc: [GDOC, DOCX, "application/msword"],
  sheet: [GSHEET, XLSX, "text/csv"],
  slides: [GSLIDES, PPTX],
  folder: [GFOLDER],
  pdf: ["application/pdf"],
};
export const kindOf = (mime: string) =>
  Object.entries(TYPES).find(([, ms]) => ms.includes(mime))?.[0] ??
  (mime.startsWith("image/") ? "image" : mime.startsWith("text/") ? "text" : "file");

const FIELDS = "id,name,mimeType,modifiedTime,webViewLink,owners(displayName,emailAddress),parents,size";
const ALL = { supportsAllDrives: true, includeItemsFromAllDrives: true, corpora: "allDrives" } as const;
const quote = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/** A Drive file id from an id or a Docs/Sheets/Slides/Drive URL, or null when `s` reads as a name. */
export function driveId(s: string): string | null {
  const u = s.match(/\/(?:d|folders)\/([\w-]{10,})/) ?? s.match(/[?&]id=([\w-]{10,})/);
  if (u) return u[1] as string;
  return /^[\w-]{25,}$/.test(s) ? s : null;
}

/** Files matching a Drive query, newest first. */
export async function listFiles(v: Vault, q: string, limit = 25, orderBy = "modifiedTime desc"): Promise<DriveFile[]> {
  const j = await gapi<{ files?: DriveFile[] }>(v, "Drive", `${DRIVE}/files`, {
    query: { q, orderBy, pageSize: Math.min(limit, 100), fields: `files(${FIELDS})`, ...ALL },
  });
  return j.files ?? [];
}

/** The query for files of the kinds named (doc, sheet, slides, folder, pdf), or "" for any. */
const typeQuery = (type?: string) => {
  if (!type) return "";
  const ms = TYPES[type];
  if (!ms) throw new ServiceError(`--type is one of ${Object.keys(TYPES).join(", ")}`);
  return `(${ms.map((m) => `mimeType = '${m}'`).join(" or ")})`;
};

/** Files whose name or text has the words, optionally of one kind or in one folder. */
export function searchFiles(v: Vault, o: { words?: string; name?: string; type?: string; folder?: string; limit?: number }) {
  const folder = o.folder ? driveId(o.folder) : null;
  if (o.folder && !folder) throw new ServiceError(`not a Drive folder id or URL: ${o.folder}`);
  const q = [
    "trashed = false",
    o.words ? `(name contains ${quote(o.words)} or fullText contains ${quote(o.words)})` : "",
    o.name ? `name contains ${quote(o.name)}` : "",
    typeQuery(o.type),
    folder ? `${quote(folder)} in parents` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  return listFiles(v, q, o.limit ?? 25);
}

/** Recent Gemini meeting notes in Drive: one request. */
export async function recentMeetingNotes(v: Vault, o: { since?: string; limit?: number } = {}): Promise<DriveFile[]> {
  const q = [
    "trashed = false",
    "(name contains 'Notes by Gemini' or name contains 'Transcript')",
    o.since ? `modifiedTime > '${o.since}'` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  return listFiles(v, q, o.limit ?? 10);
}

export const fileInfo = (v: Vault, id: string) =>
  gapi<DriveFile>(v, "Drive", `${DRIVE}/files/${encodeURIComponent(id)}`, { query: { fields: FIELDS, supportsAllDrives: true } });

/** The file `ref` names: its id or URL, or a name. A name matches exactly first, then as part of a name; it must come
 *  to one file (of `type`, when given), or the error lists the candidates. */
export async function resolveFile(v: Vault, ref: string, type?: string): Promise<DriveFile> {
  if (!ref.trim()) throw new ServiceError("give a file's URL, id or name");
  const id = driveId(ref);
  if (id) return fileInfo(v, id);
  const base = ["trashed = false", typeQuery(type)].filter(Boolean);
  for (const by of [`name = ${quote(ref)}`, `name contains ${quote(ref)}`]) {
    const files = await listFiles(v, [...base, by].join(" and "), 10);
    if (files.length === 1) return files[0] as DriveFile;
    if (files.length > 1)
      throw new GoogleError(
        `${files.length} files match "${ref}": give the one you mean by URL\n${files.map((f) => `  ${line(f)}`).join("\n")}`,
      );
  }
  throw new GoogleError(`nothing in Drive is named like "${ref}"${type ? ` (looking for a ${type})` : ""}: try radar google search`);
}

/** A file in one line: when it changed, what it is, its name, its link. */
export const line = (f: DriveFile) =>
  `${f.modifiedTime?.slice(0, 10) ?? "          "}  ${kindOf(f.mimeType).padEnd(6)}  ${f.name}  ${f.webViewLink ?? f.id}`;
const lines = (fs: DriveFile[], none: string) => (fs.length ? fs.map(line).join("\n") : none);

/** A Google Doc as plain text: one request. */
export const docText = (v: Vault, fileId: string) =>
  gapi<string>(v, `Drive export of ${fileId}`, `${DRIVE}/files/${encodeURIComponent(fileId)}/export`, {
    query: { mimeType: "text/plain" },
    text: true,
  });

/** Export formats by what the person asks for. */
const EXPORTS: Record<string, string> = {
  pdf: "application/pdf",
  docx: DOCX,
  xlsx: XLSX,
  pptx: PPTX,
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  html: "text/html",
};

/** A file's bytes: a Google Doc, Sheet or deck exported as `as`, anything else as it's stored. */
async function download(v: Vault, f: DriveFile, as?: string): Promise<Uint8Array> {
  const native = f.mimeType.startsWith("application/vnd.google-apps.");
  if (native && !as) throw new ServiceError(`${f.name} is a Google ${kindOf(f.mimeType)}: say --as ${Object.keys(EXPORTS).join("|")}`);
  const url = native
    ? `${DRIVE}/files/${encodeURIComponent(f.id)}/export?mimeType=${encodeURIComponent(EXPORTS[as as string] ?? "")}`
    : `${DRIVE}/files/${encodeURIComponent(f.id)}?alt=media&supportsAllDrives=true`;
  if (as && !EXPORTS[as]) throw new ServiceError(`--as is one of ${Object.keys(EXPORTS).join(", ")}`);
  return gapi<Uint8Array>(v, `Drive download of ${f.name}`, url, { bytes: true });
}

/** Copies a file. A .docx, .xlsx or .pptx copied with `convert` becomes a Google Doc, Sheet or deck. */
export async function copyFile(v: Vault, f: DriveFile, o: { name: string; folder?: string | null; convert?: boolean }): Promise<DriveFile> {
  const to = { [DOCX]: GDOC, [XLSX]: GSHEET, [PPTX]: GSLIDES }[f.mimeType];
  return gapi<DriveFile>(v, `Drive copy of ${f.name}`, `${DRIVE}/files/${encodeURIComponent(f.id)}/copy`, {
    query: { supportsAllDrives: true, fields: FIELDS },
    body: { name: o.name, ...(o.folder ? { parents: [o.folder] } : {}), ...(o.convert && to ? { mimeType: to } : {}) },
  });
}

/** Creates a file from text or bytes in one upload; `as` converts it into a Google Doc, Sheet or deck. */
export async function uploadFile(
  v: Vault,
  o: { name: string; data: string | Uint8Array; type: string; as?: string; folder?: string | null },
): Promise<DriveFile> {
  const boundary = `radar-${randomBytes(12).toString("hex")}`;
  const head = [
    `--${boundary}`,
    "content-type: application/json; charset=UTF-8",
    "",
    JSON.stringify({ name: o.name, ...(o.as ? { mimeType: o.as } : {}), ...(o.folder ? { parents: [o.folder] } : {}) }),
    `--${boundary}`,
    `content-type: ${o.type}`,
    "",
    "",
  ].join("\r\n");
  const enc = new TextEncoder();
  const data = typeof o.data === "string" ? enc.encode(o.data) : o.data;
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array([...enc.encode(head), ...data, ...tail]);
  return gapi<DriveFile>(v, "Drive upload", "https://www.googleapis.com/upload/drive/v3/files", {
    query: { uploadType: "multipart", supportsAllDrives: true, fields: FIELDS },
    raw: { type: `multipart/related; boundary=${boundary}`, data: body },
  });
}

export const patchFile = (v: Vault, id: string, body: object, query: Record<string, string | boolean> = {}) =>
  gapi<DriveFile>(v, "Drive", `${DRIVE}/files/${encodeURIComponent(id)}`, {
    method: "PATCH",
    query: { supportsAllDrives: true, fields: FIELDS, ...query },
    body,
  });

/** A folder by id, URL or name, or null when none is given. */
export async function folderOf(v: Vault, ref: string | undefined): Promise<string | null> {
  if (!ref) return null;
  return driveId(ref) ?? (await resolveFile(v, ref, "folder")).id;
}

const MIME_BY_EXT: Record<string, string> = {
  md: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  html: "text/html",
  pdf: "application/pdf",
  docx: DOCX,
  xlsx: XLSX,
  pptx: PPTX,
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
};

/** A share's text when it has no message of its own: Google sends its plain email with the link. */
const NO_MESSAGE = "(no message: Google's own email with the link)";

type Permission = { id: string; type: string; role: string; emailAddress?: string; domain?: string; displayName?: string };

export const driveActions: Action[] = [
  {
    verb: "search",
    text: { pos: 0 },
    access: "read",
    help: 'radar google search "<words>" [--type doc|sheet|slides|folder|pdf] [--in <folder>] [--limit 25]   files whose name or text has them',
    async run(c, a) {
      const words = a.pos.join(" ").trim();
      if (!words) throw new ServiceError('radar google search "<words>"');
      const files = await searchFiles(c, {
        words,
        type: flagOf(a, "type"),
        folder: flagOf(a, "in") ? ((await folderOf(c, flagOf(a, "in"))) ?? undefined) : undefined,
        limit: Number(flagOf(a, "limit") ?? 25),
      });
      return lines(files, `nothing in Drive has "${words}"`);
    },
  },
  {
    verb: "recent",
    access: "read",
    help: "radar google recent [--type doc|sheet|slides] [--limit 20]   the files changed most recently",
    async run(c, a) {
      const q = ["trashed = false", typeQuery(flagOf(a, "type"))].filter(Boolean).join(" and ");
      return lines(await listFiles(c, q, Number(flagOf(a, "limit") ?? 20)), "no files in Drive");
    },
  },
  {
    verb: "templates",
    text: { pos: 0 },
    access: "read",
    help: 'radar google templates ["<words>"] [--in <folder>]   Docs, Sheets and decks named like templates (or everything in a templates folder)',
    async run(c, a) {
      const folder = await folderOf(c, flagOf(a, "in"));
      const words = a.pos.join(" ").trim();
      const kinds = `(${[...(TYPES.doc ?? []), ...(TYPES.sheet ?? []), ...(TYPES.slides ?? [])].map((m) => `mimeType = '${m}'`).join(" or ")})`;
      const q = [
        "trashed = false",
        kinds,
        folder
          ? `${quote(folder)} in parents`
          : "(name contains 'template' or name contains 'Template' or name contains 'letterhead' or name contains 'Letterhead')",
        words ? `name contains ${quote(words)}` : "",
      ]
        .filter(Boolean)
        .join(" and ");
      return lines(
        await listFiles(c, q, 50, "name"),
        "no templates found: name them with “template”, or keep them in one folder and use --in <folder>",
      );
    },
  },
  {
    verb: "ls",
    access: "read",
    help: "radar google ls [<folder>]          what's in a folder (My Drive's top when none is given)",
    async run(c, a) {
      const folder = a.pos[0] ? await folderOf(c, a.pos.join(" ")) : "root";
      return lines(await listFiles(c, `trashed = false and ${quote(folder ?? "root")} in parents`, 100, "folder,name"), "(empty)");
    },
  },
  {
    verb: "info",
    access: "read",
    help: "radar google info <file>            a file's details and who it's shared with (<file>: a URL, an id or a name)",
    async run(c, a) {
      const f = await resolveFile(c, a.pos.join(" "));
      const perms = await gapi<{ permissions?: Permission[] }>(c, "Drive", `${DRIVE}/files/${encodeURIComponent(f.id)}/permissions`, {
        query: { supportsAllDrives: true, fields: "permissions(id,type,role,emailAddress,domain,displayName)" },
      }).catch(() => ({ permissions: [] as Permission[] }));
      return [
        `${f.name} (${kindOf(f.mimeType)}, ${f.mimeType})`,
        `id ${f.id}`,
        `link ${f.webViewLink ?? "?"}`,
        `changed ${f.modifiedTime}`,
        `owner ${(f.owners ?? []).map((o) => o.emailAddress ?? o.displayName).join(", ") || "a shared drive"}`,
        f.size ? `size ${f.size} bytes` : "",
        `shared with: ${(perms.permissions ?? []).map((p) => `${p.emailAddress ?? p.domain ?? p.type} (${p.role})`).join(", ") || "nobody else"}`,
      ]
        .filter(Boolean)
        .join("\n");
    },
  },
  {
    verb: "copy",
    access: "write",
    help: 'radar google copy <file> --title "<t>" [--folder <folder>]   a copy (a .docx/.xlsx/.pptx becomes a Google Doc/Sheet/deck)',
    async run(c, a) {
      const f = await resolveFile(c, a.pos.join(" "));
      const made = await copyFile(c, f, { name: needFlag(a, "title"), folder: await folderOf(c, flagOf(a, "folder")), convert: true });
      return made.webViewLink ?? made.id;
    },
  },
  {
    verb: "mkdir",
    text: { pos: 0 },
    access: "write",
    help: 'radar google mkdir "<name>" [--folder <parent>]   a new folder',
    async run(c, a) {
      const name = a.pos.join(" ").trim();
      if (!name) throw new ServiceError('radar google mkdir "<name>"');
      const parent = await folderOf(c, flagOf(a, "folder"));
      const f = await gapi<DriveFile>(c, "Drive", `${DRIVE}/files`, {
        query: { supportsAllDrives: true, fields: FIELDS },
        body: { name, mimeType: GFOLDER, ...(parent ? { parents: [parent] } : {}) },
      });
      return f.webViewLink ?? f.id;
    },
  },
  {
    verb: "move",
    access: "write",
    help: "radar google move <file> --to <folder>   move it into a folder",
    async run(c, a) {
      const f = await resolveFile(c, a.pos.join(" "));
      const to = (await folderOf(c, needFlag(a, "to"))) as string;
      await patchFile(c, f.id, {}, { addParents: to, removeParents: (f.parents ?? []).join(",") });
      return `moved ${f.name}`;
    },
  },
  {
    verb: "rename",
    text: { flags: ["to"] },
    access: "write",
    help: 'radar google rename <file> --to "<new name>"',
    async run(c, a) {
      const f = await resolveFile(c, a.pos.join(" "));
      const made = await patchFile(c, f.id, { name: needFlag(a, "to") });
      return `renamed to ${made.name}`;
    },
  },
  {
    verb: "trash",
    access: "write",
    help: "radar google trash <file>           move it to the trash (restorable for 30 days)",
    async run(c, a) {
      const f = await resolveFile(c, a.pos.join(" "));
      await patchFile(c, f.id, { trashed: true });
      return `${f.name} is in the trash (restore it from Drive's Trash within 30 days)`;
    },
  },
  {
    verb: "upload",
    access: "write",
    help: 'radar google upload <path> [--title "<t>"] [--folder <folder>] [--convert]   a file into Drive (--convert: a .md/.docx becomes a Doc, .csv/.xlsx a Sheet, .pptx a deck)',
    async run(c, a) {
      const path = a.pos[0];
      if (!path) throw new ServiceError("radar google upload <path>");
      const ext = (path.split(".").pop() ?? "").toLowerCase();
      const type = MIME_BY_EXT[ext] ?? "application/octet-stream";
      const as = a.flags.has("convert")
        ? ({ md: GDOC, txt: GDOC, html: GDOC, docx: GDOC, csv: GSHEET, xlsx: GSHEET, pptx: GSLIDES } as Record<string, string>)[ext]
        : undefined;
      if (a.flags.has("convert") && !as) throw new ServiceError(`Drive can't turn a .${ext} into a Google file`);
      const f = await uploadFile(c, {
        name: flagOf(a, "title") ?? basename(path),
        data: readFileSync(path),
        type,
        ...(as ? { as } : {}),
        folder: await folderOf(c, flagOf(a, "folder")),
      });
      return f.webViewLink ?? f.id;
    },
  },
  {
    verb: "export",
    access: "read",
    help: "radar google export <file> --out <path> [--as pdf|docx|xlsx|pptx|txt|md|csv|html]   save a copy here",
    async run(c, a) {
      const f = await resolveFile(c, a.pos.join(" "));
      const out = needFlag(a, "out");
      writeFileSync(out, await download(c, f, flagOf(a, "as")));
      return `wrote ${out}`;
    },
  },
  {
    verb: "share",
    access: "write",
    help: 'radar google share <file> --with <email> [--role reader|commenter|writer] [--message "…"]   Google emails them the link',
    send: {
      audience: "others",
      async compose(c, a) {
        const f = await resolveFile(c, a.pos.join(" "));
        const email = needFlag(a, "with");
        const role = flagOf(a, "role") ?? "reader";
        if (!["reader", "commenter", "writer"].includes(role)) throw new ServiceError("--role is reader, commenter or writer");
        return {
          target: `${f.name} shared with ${email} (${role})`,
          text: flagOf(a, "message") ?? NO_MESSAGE,
          payload: { id: f.id, email, role, message: flagOf(a, "message") ?? null },
          link: f.webViewLink ?? null,
          why: flagOf(a, "why") ?? null,
        };
      },
      async deliver(c, o) {
        const p = o.payload as { id: string; email: string; role: string; message: string | null };
        await gapi(c, "Drive sharing", `${DRIVE}/files/${encodeURIComponent(p.id)}/permissions`, {
          query: { supportsAllDrives: true, sendNotificationEmail: true, ...(o.text !== NO_MESSAGE ? { emailMessage: o.text } : {}) },
          body: { type: "user", role: p.role, emailAddress: p.email },
        });
        return `shared with ${p.email} (${p.role})${o.link ? `: ${o.link}` : ""}`;
      },
    },
  },
];
