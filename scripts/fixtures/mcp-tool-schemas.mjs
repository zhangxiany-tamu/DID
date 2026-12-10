// Reads the argument names each did_* tool declares in mcp/src/tools/*.ts
// (`defineTool({ name: "did_x", inputSchema: z.strictObject({ ... }) })`)
// without building the server, so tests can check every argument the
// validation scripts send against the server's real declarations.
//
// ## Contents
// - [Scanner](#scanner)
// - [Tool schemas](#tool-schemas)
// - [Literal callTool arguments](#literal-calltool-arguments)

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const MCP_TOOLS_DIR = fileURLToPath(new URL("../../mcp/src/tools/", import.meta.url));
const OPTIONAL_PATTERN = /\.(optional|nullish)\(\)|\.default\(/;
const QUOTES = new Set(["\"", "'", "`"]);

// ## Scanner

function skipString(src, i) {
  const quote = src[i];
  let j = i + 1;
  while (j < src.length && src[j] !== quote) j += src[j] === "\\" ? 2 : 1;
  return j + 1;
}

function skipComment(src, i) {
  if (src.startsWith("//", i)) {
    const end = src.indexOf("\n", i);
    return end === -1 ? src.length : end;
  }
  if (src.startsWith("/*", i)) return src.indexOf("*/", i + 2) + 2;
  return i;
}

// Splits the object literal whose "{" is at `open` into its top-level entries.
export function objectEntries(src, open) {
  const entries = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < src.length;) {
    const next = skipComment(src, i);
    if (next !== i) { i = next; continue; }
    const ch = src[i];
    if (QUOTES.has(ch)) { i = skipString(src, i); continue; }
    if ("{[(".includes(ch)) depth += 1;
    if ("}])".includes(ch)) depth -= 1;
    if ((ch === "," && depth === 1) || depth === 0) {
      const text = src.slice(start, i).trim();
      if (text) entries.push(text);
      start = i + 1;
      if (depth === 0) return { entries, end: i };
    }
    i += 1;
  }
  throw new Error("unbalanced object literal");
}

function entryKey(entry) {
  const stripped = entry.replace(/^(\s*(\/\/[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*/, "");
  if (stripped.startsWith("...")) return { spread: stripped.slice(3).trim() };
  const match = stripped.match(/^["']?([A-Za-z_$][\w$]*)["']?\s*:/);
  return match ? { key: match[1], value: stripped.slice(match[0].length).trim() } : { shorthand: stripped };
}

// ## Tool schemas

function constantDefinitions(sources) {
  const defs = new Map();
  for (const src of sources) {
    for (const match of src.matchAll(/(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*=\s*([\s\S]*?);\n/g)) {
      defs.set(match[1], match[2]);
    }
  }
  return defs;
}

function isOptional(value, constants) {
  if (OPTIONAL_PATTERN.test(value)) return true;
  const ident = value.match(/^([A-Z][A-Z0-9_]*)\b/);
  return Boolean(ident && OPTIONAL_PATTERN.test(constants.get(ident[1]) ?? ""));
}

function toolSchema(src, file, constants) {
  const name = src.match(/defineTool\(\{\s*name:\s*"([^"]+)"/)?.[1];
  const at = src.indexOf("inputSchema: z.strictObject(");
  if (!name || at === -1) return null;
  const { entries } = objectEntries(src, src.indexOf("{", at));
  const parsed = entries.map(entryKey);
  const unsupported = parsed.filter((e) => !e.key);
  if (unsupported.length > 0) {
    throw new Error(`${file}: cannot read schema entries ${JSON.stringify(unsupported)}; update ${import.meta.url}`);
  }
  return {
    name,
    file,
    declared: parsed.map((e) => e.key),
    required: parsed.filter((e) => !isOptional(e.value, constants)).map((e) => e.key),
  };
}

// Map of tool name -> { name, file, declared, required }.
export function readToolSchemas(toolsDir = MCP_TOOLS_DIR) {
  const files = readdirSync(toolsDir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const sources = files.map((file) => ({ file, src: readFileSync(join(toolsDir, file), "utf8") }));
  const constants = constantDefinitions(sources.map((s) => s.src));
  const schemas = sources.map(({ file, src }) => toolSchema(src, file, constants)).filter(Boolean);
  return new Map(schemas.map((schema) => [schema.name, schema]));
}

// JSON Schema in the shape tools/list serves (property bodies omitted).
export function listedInputSchema({ declared, required }) {
  return {
    type: "object",
    properties: Object.fromEntries(declared.map((key) => [key, {}])),
    required,
    additionalProperties: false,
  };
}

// ## Literal callTool arguments

// Every `callTool("did_x", { ... })` / `callToolRaw(...)` with a literal
// object in `src`: [{ tool, keys, spreads, unvalidated }]. Spread entries
// cannot be read statically and are returned separately; `unvalidated` marks
// deliberate negative tests that pass `{ validate: false }`.
export function literalToolCalls(src) {
  const calls = [];
  for (const match of src.matchAll(/callTool(?:Raw)?\(\s*"(did_[a-z_]+)"\s*,\s*\{/g)) {
    const open = match.index + match[0].length - 1;
    const { entries, end } = objectEntries(src, open);
    const parsed = entries.map(entryKey);
    calls.push({
      tool: match[1],
      keys: parsed.map((e) => e.key ?? e.shorthand).filter(Boolean),
      spreads: parsed.filter((e) => e.spread).map((e) => e.spread),
      unvalidated: /^\s*,\s*\{\s*validate:\s*false/.test(src.slice(end + 1)),
    });
  }
  return calls;
}
