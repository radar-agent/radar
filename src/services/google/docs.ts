// Google Docs Radar writes: a new Doc from Markdown, or a copy of a template filled in.
import { randomBytes } from "node:crypto";
import { accessToken, apiError, GoogleError, type Vault } from "./auth.ts";
import { type DriveFile, driveId, GDOC } from "./drive.ts";

/** The Google Doc a template names: its id, its URL, or its exact name (which must match one Doc). */
async function templateId(template: string, token: string): Promise<string> {
  const id = driveId(template);
  if (id) return id;
  const url = new URL("https://www.googleapis.com/drive/v3/files");
  for (const [k, val] of Object.entries({
    q: `name = '${template.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}' and mimeType = '${GDOC}' and trashed = false`,
    pageSize: "5",
    fields: "files(id,name,webViewLink)",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
    corpora: "allDrives",
  }))
    url.searchParams.set(k, val);
  const r = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!r.ok) throw await apiError("Drive", r);
  const files = ((await r.json()) as { files?: DriveFile[] }).files ?? [];
  if (files.length === 1) return (files[0] as DriveFile).id;
  if (!files.length) throw new GoogleError(`no Google Doc named "${template}" in Drive (give its exact name, its id or its URL)`);
  throw new GoogleError(
    `${files.length} Google Docs are named "${template}": give the one you mean by URL\n${files.map((f) => `  ${f.webViewLink ?? f.id}`).join("\n")}`,
  );
}

export type NewDoc = {
  title: string;
  /** Markdown without a template (Drive converts it: headings, lists, emphasis, links, tables); plain text in one. */
  body: string;
  /** A Google Doc to copy (its id, URL or exact name). `{{title}}` and `{{body}}` in it are filled in; without
   *  `{{body}}` the body goes at its end. */
  template?: string;
  /** The folder to put it in (an id or URL); otherwise the template's folder, or My Drive. */
  folder?: string;
};

/** Writes a new Google Doc: one upload, or with a template a copy and one or two edits. */
export async function createDoc(v: Vault, d: NewDoc): Promise<{ id: string; url: string }> {
  const token = await accessToken(v);
  const auth = { authorization: `Bearer ${token}` };
  const folder = d.folder ? driveId(d.folder) : null;
  if (d.folder && !folder) throw new GoogleError(`not a Drive folder id or URL: ${d.folder}`);
  const parents = folder ? { parents: [folder] } : {};
  const fields = "supportsAllDrives=true&fields=id,webViewLink";
  const urlOf = (f: { id: string; webViewLink?: string }) => f.webViewLink ?? `https://docs.google.com/document/d/${f.id}/edit`;

  if (!d.template) {
    const boundary = `radar-${randomBytes(12).toString("hex")}`;
    const body = [
      `--${boundary}`,
      "content-type: application/json; charset=UTF-8",
      "",
      JSON.stringify({ name: d.title, mimeType: GDOC, ...parents }),
      `--${boundary}`,
      "content-type: text/markdown; charset=UTF-8",
      "",
      d.body,
      `--${boundary}--`,
      "",
    ].join("\r\n");
    const r = await fetch(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&${fields}`, {
      method: "POST",
      headers: { ...auth, "content-type": `multipart/related; boundary=${boundary}` },
      body,
    });
    if (!r.ok) throw await apiError("Drive", r);
    const f = (await r.json()) as { id: string; webViewLink?: string };
    return { id: f.id, url: urlOf(f) };
  }

  const from = await templateId(d.template, token);
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(from)}/copy?${fields}`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ name: d.title, ...parents }),
  });
  if (!r.ok) throw await apiError(`Drive copy of the template ${d.template}`, r);
  const f = (await r.json()) as { id: string; webViewLink?: string };
  const made = { id: f.id, url: urlOf(f) };

  const edit = async (requests: object[]) => {
    const e = await fetch(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(made.id)}:batchUpdate`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ requests }),
    });
    if (!e.ok) {
      const err = await apiError("Google Docs", e);
      throw new GoogleError(`made ${made.url} from the template, but couldn't fill it in: ${err.message}`);
    }
    return ((await e.json()) as { replies?: { replaceAllText?: { occurrencesChanged?: number } }[] }).replies ?? [];
  };
  const replace = (key: string, text: string) => ({
    replaceAllText: { containsText: { text: `{{${key}}}`, matchCase: true }, replaceText: text },
  });
  const replies = await edit([replace("title", d.title), replace("body", d.body)]);
  if (!replies[1]?.replaceAllText?.occurrencesChanged)
    await edit([{ insertText: { endOfSegmentLocation: { segmentId: "" }, text: `\n${d.body}` } }]);
  return made;
}
