// Google Sheets: reading a sheet's tabs and ranges, writing and appending rows (formulas as typed), clearing ranges,
// new spreadsheets and tabs. Values go in and out as CSV, so a range round-trips through a file.
import { type Action, flagOf, needFlag, ServiceError, textFrom } from "../service.ts";
import { gapi, SHEETS } from "./api.ts";
import type { Vault } from "./auth.ts";
import { folderOf, GSHEET, patchFile, resolveFile } from "./drive.ts";

type Tab = { properties: { sheetId: number; title: string; gridProperties?: { rowCount?: number; columnCount?: number } } };
type Book = { spreadsheetId: string; spreadsheetUrl?: string; properties: { title: string }; sheets?: Tab[] };

/** CSV text as rows of cells (quotes, doubled quotes and line breaks in quotes understood). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\n");

const book = (v: Vault, id: string) =>
  gapi<Book>(v, "Google Sheets", `${SHEETS}/${encodeURIComponent(id)}`, {
    query: { fields: "spreadsheetId,spreadsheetUrl,properties.title,sheets.properties(sheetId,title,gridProperties)" },
  });

/** A range's values, as shown in the sheet. */
export const values = async (v: Vault, id: string, range: string): Promise<string[][]> =>
  (
    await gapi<{ values?: string[][] }>(v, "Google Sheets", `${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}`, {
      query: { valueRenderOption: "FORMATTED_VALUE" },
    })
  ).values ?? [];

/** Every tab of a spreadsheet as CSV, each under its name, at most `rows` rows a tab. */
export async function sheetText(v: Vault, id: string, rows = 200): Promise<string> {
  const b = await book(v, id);
  const out: string[] = [];
  for (const t of b.sheets ?? []) {
    const name = t.properties.title;
    const vals = await values(v, id, `'${name.replace(/'/g, "''")}'!A1:ZZ${rows}`);
    const total = t.properties.gridProperties?.rowCount ?? vals.length;
    out.push(`## ${name}${vals.length >= rows && total > rows ? ` (first ${rows} rows; read more with --range)` : ""}`, toCsv(vals), "");
  }
  return out.join("\n").trim();
}

const sheetId = async (v: Vault, ref: string) => {
  const f = await resolveFile(v, ref, "sheet");
  if (f.mimeType !== GSHEET) throw new ServiceError(`${f.name} isn't a Google Sheet (it's ${f.mimeType}): radar google copy it first`);
  return f;
};
const rowsFrom = (a: Parameters<typeof textFrom>[0]) => {
  const rows = parseCsv(textFrom(a, "values"));
  if (!rows.length) throw new ServiceError("--values has no rows");
  return rows;
};

export const sheetsActions: Action[] = [
  {
    verb: "sheet",
    access: "read",
    help: 'radar google sheet <sheet> [--range "Tab!A1:D20"]   a spreadsheet\'s tabs and values as CSV (<sheet>: a URL, an id or a name)',
    async run(c, a) {
      const f = await sheetId(c, a.pos.join(" "));
      const range = flagOf(a, "range");
      if (range) return toCsv(await values(c, f.id, range)) || "(empty)";
      const b = await book(c, f.id);
      const tabs = (b.sheets ?? [])
        .map(
          (t) =>
            `${t.properties.title} (${t.properties.gridProperties?.rowCount ?? "?"}×${t.properties.gridProperties?.columnCount ?? "?"})`,
        )
        .join(", ");
      return [`${b.properties.title}: ${b.spreadsheetUrl ?? f.webViewLink ?? f.id}`, `tabs: ${tabs}`, "", await sheetText(c, f.id)].join(
        "\n",
      );
    },
  },
  {
    verb: "sheet-write",
    access: "write",
    help: 'radar google sheet-write <sheet> --range "Tab!A1" --values <csv file|->   write rows from there (formulas like =SUM(A1:A9) work)',
    async run(c, a) {
      const f = await sheetId(c, a.pos.join(" "));
      const range = needFlag(a, "range");
      const r = await gapi<{ updatedCells?: number; updatedRange?: string }>(
        c,
        "Google Sheets",
        `${SHEETS}/${encodeURIComponent(f.id)}/values/${encodeURIComponent(range)}`,
        { method: "PUT", query: { valueInputOption: "USER_ENTERED" }, body: { range, values: rowsFrom(a) } },
      );
      return `wrote ${r.updatedCells ?? 0} cell(s) in ${r.updatedRange ?? range}`;
    },
  },
  {
    verb: "sheet-append",
    access: "write",
    help: 'radar google sheet-append <sheet> --values <csv file|-> [--range "Tab"]   add rows after the last one with data',
    async run(c, a) {
      const f = await sheetId(c, a.pos.join(" "));
      const range = flagOf(a, "range") ?? "A1";
      const r = await gapi<{ updates?: { updatedRows?: number; updatedRange?: string } }>(
        c,
        "Google Sheets",
        `${SHEETS}/${encodeURIComponent(f.id)}/values/${encodeURIComponent(range)}:append`,
        { query: { valueInputOption: "USER_ENTERED", insertDataOption: "INSERT_ROWS" }, body: { values: rowsFrom(a) } },
      );
      return `added ${r.updates?.updatedRows ?? 0} row(s) at ${r.updates?.updatedRange ?? range}`;
    },
  },
  {
    verb: "sheet-clear",
    access: "write",
    help: 'radar google sheet-clear <sheet> --range "Tab!A2:D"   empty those cells (formatting stays)',
    async run(c, a) {
      const f = await sheetId(c, a.pos.join(" "));
      const range = needFlag(a, "range");
      await gapi(c, "Google Sheets", `${SHEETS}/${encodeURIComponent(f.id)}/values/${encodeURIComponent(range)}:clear`, { body: {} });
      return `cleared ${range}`;
    },
  },
  {
    verb: "sheet-new",
    access: "write",
    help: 'radar google sheet-new --title "<t>" [--values <csv file|->] [--folder <folder>]   a new spreadsheet, optionally with rows',
    async run(c, a) {
      const b = await gapi<Book>(c, "Google Sheets", SHEETS, { body: { properties: { title: needFlag(a, "title") } } });
      if (a.flags.has("values"))
        await gapi(c, "Google Sheets", `${SHEETS}/${encodeURIComponent(b.spreadsheetId)}/values/A1`, {
          method: "PUT",
          query: { valueInputOption: "USER_ENTERED" },
          body: { range: "A1", values: rowsFrom(a) },
        });
      const folder = await folderOf(c, flagOf(a, "folder"));
      if (folder) await patchFile(c, b.spreadsheetId, {}, { addParents: folder, removeParents: "root" });
      return b.spreadsheetUrl ?? b.spreadsheetId;
    },
  },
  {
    verb: "sheet-tab",
    text: { flags: ["add", "delete", "rename", "to"] },
    access: "write",
    help: 'radar google sheet-tab <sheet> --add "<name>" | --delete "<name>" | --rename "<old>" --to "<new>"   manage its tabs',
    async run(c, a) {
      const f = await sheetId(c, a.pos.join(" "));
      const tabs = (await book(c, f.id)).sheets ?? [];
      const find = (name: string) => {
        const t = tabs.find((x) => x.properties.title === name);
        if (!t) throw new ServiceError(`no tab "${name}" (it has ${tabs.map((x) => x.properties.title).join(", ")})`);
        return t.properties.sheetId;
      };
      const add = flagOf(a, "add");
      const del = flagOf(a, "delete");
      const ren = flagOf(a, "rename");
      const request = add
        ? { addSheet: { properties: { title: add } } }
        : del
          ? { deleteSheet: { sheetId: find(del) } }
          : ren
            ? { updateSheetProperties: { properties: { sheetId: find(ren), title: needFlag(a, "to") }, fields: "title" } }
            : null;
      if (!request) throw new ServiceError("say --add, --delete or --rename … --to …");
      await gapi(c, "Google Sheets", `${SHEETS}/${encodeURIComponent(f.id)}:batchUpdate`, { body: { requests: [request] } });
      return `${f.name}: ${add ? `added ${add}` : del ? `deleted ${del}` : `renamed ${ren}`}`;
    },
  },
];
