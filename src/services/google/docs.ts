// Google Docs: a new Doc from Markdown or from a template (a Doc or a .docx, by URL, id or name), and edits to an
// existing Doc: text added at its start or end, text replaced, {{placeholders}} filled.

import { unwrapProse } from "../../lib/prose.ts";
import { type Action, type ActionArgs, flagOf, needFlag, ServiceError, textFrom } from "../service.ts";
import { DOCS, gapi } from "./api.ts";
import { GoogleError, type Vault } from "./auth.ts";
import { copyFile, type DriveFile, folderOf, GDOC, resolveFile, uploadFile } from "./drive.ts";

export type NewDoc = {
  title: string;
  /** Markdown without a template (Drive converts it: headings, lists, emphasis, links, tables); plain text in one. */
  body: string;
  /** A Doc or .docx to copy (its id, URL or name). `{{title}}` and `{{body}}` in it are filled in; without `{{body}}`
   *  the body goes at its end. */
  template?: string;
  /** The folder to put it in (an id, URL or name); otherwise the template's folder, or My Drive. */
  folder?: string;
  /** More placeholders to fill: `{{key}}` → value. */
  fill?: Record<string, string>;
};

const urlOf = (f: Pick<DriveFile, "id" | "webViewLink">) => f.webViewLink ?? `https://docs.google.com/document/d/${f.id}/edit`;

type Reply = { replaceAllText?: { occurrencesChanged?: number } };
/** Applies Docs edits in one request; returns each one's reply. */
export const editDoc = async (v: Vault, id: string, requests: object[]): Promise<Reply[]> =>
  (await gapi<{ replies?: Reply[] }>(v, "Google Docs", `${DOCS}/${encodeURIComponent(id)}:batchUpdate`, { body: { requests } })).replies ??
  [];

const replace = (find: string, text: string) => ({ replaceAllText: { containsText: { text: find, matchCase: true }, replaceText: text } });
const fillAll = (fill: Record<string, string>) => Object.entries(fill).map(([k, val]) => replace(`{{${k}}}`, val));
const append = (text: string) => ({ insertText: { endOfSegmentLocation: { segmentId: "" }, text } });
const prepend = (text: string) => ({ insertText: { location: { index: 1 }, text } });

/** Writes a new Google Doc: one upload, or with a template a copy and one or two edits. */
export async function createDoc(v: Vault, d: NewDoc): Promise<{ id: string; url: string }> {
  const folder = await folderOf(v, d.folder);
  if (!d.template) {
    const f = await uploadFile(v, { name: d.title, data: d.body, type: "text/markdown; charset=UTF-8", as: GDOC, folder });
    if (d.fill && Object.keys(d.fill).length) await editDoc(v, f.id, fillAll(d.fill));
    return { id: f.id, url: urlOf(f) };
  }
  const from = await resolveFile(v, d.template, "doc");
  const f = await copyFile(v, from, { name: d.title, folder, convert: true });
  const made = { id: f.id, url: urlOf(f) };
  try {
    const replies = await editDoc(v, made.id, [replace("{{title}}", d.title), replace("{{body}}", d.body), ...fillAll(d.fill ?? {})]);
    if (!replies[1]?.replaceAllText?.occurrencesChanged) await editDoc(v, made.id, [append(`\n${d.body}`)]);
  } catch (e) {
    throw new GoogleError(`made ${made.url} from the template, but couldn't fill it in: ${(e as Error).message}`);
  }
  return made;
}

/** `--fill key=value` flags as placeholders. */
const fills = (a: ActionArgs): Record<string, string> =>
  Object.fromEntries(
    (a.flags.get("fill") ?? []).map((kv) => {
      const i = kv.indexOf("=");
      if (i < 1) throw new ServiceError(`--fill takes key=value (for {{key}} in the Doc), got ${kv}`);
      return [kv.slice(0, i), kv.slice(i + 1)];
    }),
  );

export const docsActions: Action[] = [
  {
    verb: "doc",
    access: "write",
    help: [
      'radar google doc --title "<t>" --body <file|->   write a new Google Doc (markdown) and print its link',
      "  [--template <doc>] [--folder <folder>] [--fill key=value]…   copy a template (a Doc or .docx, by URL, id or name), filling {{title}}, {{body}} (or adding at its end) and {{key}}",
    ],
    async run(c, a) {
      const doc = await createDoc(c, {
        title: needFlag(a, "title"),
        body: unwrapProse(textFrom(a, "body")),
        template: flagOf(a, "template"),
        folder: flagOf(a, "folder"),
        fill: fills(a),
      });
      return doc.url;
    },
  },
  {
    verb: "edit",
    text: { flags: ["replace", "with"] },
    access: "write",
    help: [
      'radar google edit <doc> [--append <file|->] [--prepend <file|->] [--replace "<old>" --with "<new>"] [--fill key=value]…',
      "                                   change an existing Doc: text at its end or start, every <old> replaced, {{key}} filled",
    ],
    async run(c, a) {
      const f = await resolveFile(c, a.pos.join(" "), "doc");
      if (f.mimeType !== GDOC) throw new ServiceError(`${f.name} isn't a Google Doc (it's ${f.mimeType}): radar google copy it first`);
      const requests: object[] = [];
      const old = flagOf(a, "replace");
      if (old !== undefined) requests.push(replace(old, needFlag(a, "with")));
      requests.push(...fillAll(fills(a)));
      if (a.flags.has("prepend")) requests.push(prepend(`${unwrapProse(textFrom(a, "prepend")).replace(/\n?$/, "\n")}`));
      if (a.flags.has("append")) requests.push(append(`\n${unwrapProse(textFrom(a, "append"))}`));
      if (!requests.length) throw new ServiceError("say what to change: --append, --prepend, --replace … --with …, or --fill key=value");
      const replies = await editDoc(c, f.id, requests);
      const replaced = replies.reduce((n, r) => n + (r.replaceAllText?.occurrencesChanged ?? 0), 0);
      return `${f.name} changed${old !== undefined || a.flags.has("fill") ? ` (${replaced} replacement${replaced === 1 ? "" : "s"})` : ""}: ${urlOf(f)}`;
    },
  },
];
