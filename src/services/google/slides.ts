// Google Slides: a deck's text slide by slide (speaker notes included), new decks (blank or a template's copy), slides
// added with a title and body, and {{placeholders}} filled across a deck.
import { randomBytes } from "node:crypto";
import { type Action, type ActionArgs, flagOf, needFlag, ServiceError, textFrom } from "../service.ts";
import { gapi, SLIDES } from "./api.ts";
import type { Vault } from "./auth.ts";
import { copyFile, folderOf, GSLIDES, patchFile, resolveFile } from "./drive.ts";

type Text = { textElements?: { textRun?: { content?: string } }[] };
type Element = { objectId: string; shape?: { text?: Text }; table?: { tableRows?: { tableCells?: { text?: Text }[] }[] } };
type Page = {
  objectId: string;
  pageElements?: Element[];
  slideProperties?: { notesPage?: { pageElements?: Element[]; notesProperties?: { speakerNotesObjectId?: string } } };
};
type Deck = { presentationId: string; title: string; slides?: Page[] };

const textOf = (t?: Text) => (t?.textElements ?? []).map((e) => e.textRun?.content ?? "").join("");
const elementText = (e: Element) =>
  e.shape?.text
    ? textOf(e.shape.text)
    : (e.table?.tableRows ?? []).map((r) => (r.tableCells ?? []).map((c) => textOf(c.text).trim()).join(" | ")).join("\n");
const urlOf = (id: string) => `https://docs.google.com/presentation/d/${id}/edit`;

/** A deck as text: each slide's words, then its speaker notes. */
export async function slidesText(v: Vault, id: string): Promise<string> {
  const d = await gapi<Deck>(v, "Google Slides", `${SLIDES}/${encodeURIComponent(id)}`);
  return [
    `${d.title}: ${urlOf(d.presentationId)}`,
    ...(d.slides ?? []).map((s, i) => {
      const words = (s.pageElements ?? [])
        .map(elementText)
        .map((t) => t.trim())
        .filter(Boolean)
        .join("\n");
      const notesId = s.slideProperties?.notesPage?.notesProperties?.speakerNotesObjectId;
      const notes = (s.slideProperties?.notesPage?.pageElements ?? []).find((e) => e.objectId === notesId);
      const n = notes ? elementText(notes).trim() : "";
      return `\n## Slide ${i + 1} (${s.objectId})\n${words || "(no text)"}${n ? `\n\nNotes: ${n}` : ""}`;
    }),
  ].join("\n");
}

const deckOf = async (v: Vault, ref: string) => {
  const f = await resolveFile(v, ref, "slides");
  if (f.mimeType !== GSLIDES)
    throw new ServiceError(`${f.name} isn't a Google Slides deck (it's ${f.mimeType}): radar google copy it first`);
  return f;
};
const edit = (v: Vault, id: string, requests: object[]) =>
  gapi<{ replies?: { replaceAllText?: { occurrencesChanged?: number } }[] }>(
    v,
    "Google Slides",
    `${SLIDES}/${encodeURIComponent(id)}:batchUpdate`,
    { body: { requests } },
  );
const oid = () => `radar_${randomBytes(8).toString("hex")}`;
const fills = (a: ActionArgs) =>
  (a.flags.get("fill") ?? []).map((kv) => {
    const i = kv.indexOf("=");
    if (i < 1) throw new ServiceError(`--fill takes key=value (for {{key}} in the deck), got ${kv}`);
    return { replaceAllText: { containsText: { text: `{{${kv.slice(0, i)}}}`, matchCase: true }, replaceText: kv.slice(i + 1) } };
  });

export const slidesActions: Action[] = [
  {
    verb: "slides-new",
    access: "write",
    help: 'radar google slides-new --title "<t>" [--template <deck>] [--folder <folder>] [--fill key=value]…   a new deck: blank, or a template\'s copy with {{key}} filled',
    async run(c, a) {
      const title = needFlag(a, "title");
      const folder = await folderOf(c, flagOf(a, "folder"));
      let id: string;
      if (flagOf(a, "template")) {
        id = (await copyFile(c, await resolveFile(c, flagOf(a, "template") as string, "slides"), { name: title, folder, convert: true }))
          .id;
      } else {
        id = (await gapi<Deck>(c, "Google Slides", SLIDES, { body: { title } })).presentationId;
        if (folder) await patchFile(c, id, {}, { addParents: folder, removeParents: "root" });
      }
      const f = fills(a);
      if (f.length) await edit(c, id, f);
      return urlOf(id);
    },
  },
  {
    verb: "slides-add",
    access: "write",
    help: 'radar google slides-add <deck> --title "<t>" [--body <file|->] [--notes <file|->] [--at <n>]   a slide with a title and body (at the end, or as slide n)',
    async run(c, a) {
      const f = await deckOf(c, a.pos.join(" "));
      const [slide, title, body] = [oid(), oid(), oid()];
      const at = flagOf(a, "at");
      const requests: object[] = [
        {
          createSlide: {
            objectId: slide,
            ...(at ? { insertionIndex: Math.max(0, Number(at) - 1) } : {}),
            slideLayoutReference: { predefinedLayout: "TITLE_AND_BODY" },
            placeholderIdMappings: [
              { layoutPlaceholder: { type: "TITLE" }, objectId: title },
              { layoutPlaceholder: { type: "BODY" }, objectId: body },
            ],
          },
        },
        { insertText: { objectId: title, text: needFlag(a, "title") } },
      ];
      if (a.flags.has("body")) requests.push({ insertText: { objectId: body, text: textFrom(a, "body").trimEnd() } });
      await edit(c, f.id, requests);
      if (a.flags.has("notes")) {
        const d = await gapi<Deck>(c, "Google Slides", `${SLIDES}/${encodeURIComponent(f.id)}`);
        const notesId = d.slides?.find((s) => s.objectId === slide)?.slideProperties?.notesPage?.notesProperties?.speakerNotesObjectId;
        if (notesId) await edit(c, f.id, [{ insertText: { objectId: notesId, text: textFrom(a, "notes").trimEnd() } }]);
      }
      return `added a slide to ${f.name}: ${urlOf(f.id)}#slide=id.${slide}`;
    },
  },
  {
    verb: "slides-fill",
    text: { flags: ["replace", "with"] },
    access: "write",
    help: 'radar google slides-fill <deck> --fill key=value… [--replace "<old>" --with "<new>"]   fill {{key}} or replace text across the deck',
    async run(c, a) {
      const f = await deckOf(c, a.pos.join(" "));
      const requests: object[] = fills(a);
      const old = flagOf(a, "replace");
      if (old !== undefined)
        requests.push({ replaceAllText: { containsText: { text: old, matchCase: true }, replaceText: needFlag(a, "with") } });
      if (!requests.length) throw new ServiceError("say --fill key=value or --replace … --with …");
      const r = await edit(c, f.id, requests);
      const n = (r.replies ?? []).reduce((x, y) => x + (y.replaceAllText?.occurrencesChanged ?? 0), 0);
      return `${f.name}: ${n} replacement${n === 1 ? "" : "s"}: ${urlOf(f.id)}`;
    },
  },
];
