// CSV and numeric helpers for the DID Examples validation panels. All
// functions are pure except the explicit file readers and writers.
//
// ## Contents
// - [Parsing](#parsing)
// - [Writing](#writing)
// - [Values](#values)
// - [Row helpers](#row-helpers)

import { readFileSync, writeFileSync } from "node:fs";

// ## Parsing

function splitCsvRecords(text) {
  const records = [];
  let record = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      record.push(field);
      field = "";
    } else if (ch === "\n") {
      records.push([...record, field]);
      record = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  return field.length > 0 || record.length > 0 ? [...records, [...record, field]] : records;
}

export function parseCsvWithHeader(text) {
  const records = splitCsvRecords(text);
  if (records.length === 0) return { header: [], rows: [] };
  const [header, ...body] = records;
  const rows = body
    .filter((record) => record.some((value) => value !== ""))
    .map((record) => Object.fromEntries(header.map((col, i) => [col, record[i] ?? ""])));
  return { header, rows };
}

export function parseCsv(text) {
  return parseCsvWithHeader(text).rows;
}

export function readCsvWithHeader(path) {
  return parseCsvWithHeader(readFileSync(path, "utf8"));
}

export function readCsv(path) {
  return readCsvWithHeader(path).rows;
}

// ## Writing

export function csvEscape(value) {
  const raw = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw;
}

export function formatCsv(rows, columns) {
  const lines = [columns.map(csvEscape).join(","),
    ...rows.map((row) => columns.map((col) => csvEscape(row[col])).join(","))];
  return `${lines.join("\n")}\n`;
}

export function writeCsv(path, rows, columns) {
  writeFileSync(path, formatCsv(rows, columns));
}

// ## Values

export function num(value) {
  if (value === null || value === undefined) return NaN;
  const s = String(value).trim();
  if (s === "" || s.toUpperCase() === "NA" || s === ".") return NaN;
  return Number(s);
}

export function fmt(value, digits = 4) {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toFixed(digits)
    : "NA";
}

export function uniqueSorted(values) {
  return [...new Set(values)].sort((a, b) => String(a).localeCompare(String(b)));
}

// ## Row helpers

export function countBy(rows, keyFn) {
  return rows.reduce((counts, row) => {
    const key = keyFn(row);
    return counts.set(key, (counts.get(key) || 0) + 1);
  }, new Map());
}

// Builds a new Map of key -> rows; input rows are not modified.
export function groupBy(rows, keyFn) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

export function weightedMean(rows, valueCol, weightCol) {
  const totals = rows.reduce((acc, row) => {
    const value = num(row[valueCol]);
    const weight = num(row[weightCol]);
    return Number.isFinite(value) && Number.isFinite(weight) && weight > 0
      ? { numerator: acc.numerator + value * weight, denominator: acc.denominator + weight }
      : acc;
  }, { numerator: 0, denominator: 0 });
  return totals.denominator > 0 ? totals.numerator / totals.denominator : NaN;
}

// Returns new rows with `targetCol` set to a 1-based id in sorted source order.
export function withMappedId(rows, sourceCol, targetCol) {
  const ids = new Map(uniqueSorted(rows.map((r) => r[sourceCol])).map((v, i) => [v, String(i + 1)]));
  return rows.map((row) => ({ ...row, [targetCol]: ids.get(row[sourceCol]) }));
}
