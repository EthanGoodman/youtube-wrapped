/**
 * CSV as exports write it (RFC 4180, like Python's csv module with the default dialect): fields separated by
 * commas, optionally in double quotes; inside quotes, "" is a quote and commas and line breaks are literal.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "") {
      quoted = true;
      i++;
    } else if (ch === ",") {
      row.push(field);
      field = "";
      i++;
    } else if (ch === "\r" || ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Rows as objects keyed by the header (lower-cased, trimmed), like csv.DictReader; blank rows dropped. */
export function csvRecords(text: string): { header: string[]; rows: Record<string, string>[] } {
  const [head = [], ...body] = parseCsv(text.replace(/^﻿/, ""));
  const header = head.map((h) => h.trim());
  const keys = header.map((h) => h.toLowerCase());
  const rows: Record<string, string>[] = [];
  for (const r of body) {
    if (!r.some((v) => v.trim())) continue;
    const o: Record<string, string> = {};
    keys.forEach((k, i) => (o[k] = (r[i] ?? "").trim()));
    rows.push(o);
  }
  return { header, rows };
}
