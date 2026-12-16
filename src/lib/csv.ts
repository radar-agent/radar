// Comma-separated values as RFC 4180 writes them: fields in double quotes may hold commas, line breaks and doubled
// quotes. Reads a file whose first row names its columns.

/** The rows of `text`, each a list of fields. A trailing empty line is no row. */
export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** The rows of `text` as records keyed by the first row's column names. */
export function csvRecords(text: string): Record<string, string>[] {
  const [head, ...rest] = csvRows(text.replace(/^﻿/, ""));
  if (!head) return [];
  return rest.filter((r) => r.some((f) => f !== "")).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}
