import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// Claims in the docs that can be recounted from the code: which MCP tools
// exist, how many tools and estimators there are, and the lock file's version.
// A doc that drifts from the code fails here rather than misleading a reader.
// The last test keeps SKILL.md within the size other clients load whole.
//
// ## Contents
// - [What the code says](#what-the-code-says)
// - [Tool names](#tool-names)
// - [Counts](#counts)
// - [Lock file](#lock-file)
// - [Skill size](#skill-size)

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const asNumber = (word) => NUMBER_WORDS[word.toLowerCase()] ?? Number(word);

// Docs that describe the toolkit as it is now. MIGRATION.md, CHANGELOG.md and
// docs/maintenance/ record past releases, so their counts may be old.
const CURRENT_DOCS = [
  'README.md', 'skill/SKILL.md', 'skill/METHOD_MATRIX.md', 'mcp/README.md',
  'workflow/README.md', 'docs/maintainers.md',
];
const STEP_GUIDES = readdirSync(join(ROOT, 'skill/references'))
  .filter((file) => /^did-.*\.md$/.test(file))
  .map((file) => `skill/references/${file}`);

// `did_*` identifiers in the docs that are not MCP tools: R functions of other
// packages, an R attribute, a guide file and a local variable in a recipe.
const NOT_TOOLS = new Set([
  'did_had', 'did_imputation', 'did_multiplegt', 'did_multiplegt_dyn',
  'did_never_treated_sentinels', 'did_quick_start', 'did_sums',
]);

// ## What the code says

function registeredTools() {
  const index = read('mcp/src/tools/index.ts').replace(/\/\/.*$/gm, '');
  const list = index.match(/export const DID_TOOLS[^=]*=\s*\[([\s\S]*?)\];/);
  assert.ok(list, 'DID_TOOLS not found in mcp/src/tools/index.ts');
  const names = new Map();
  for (const file of readdirSync(join(ROOT, 'mcp/src/tools'))) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    const source = read(`mcp/src/tools/${file}`);
    for (const m of source.matchAll(/export const (\w+)\s*=\s*defineTool\(\{\s*name:\s*"(did_[a-z_]+)"/g)) {
      names.set(m[1], m[2]);
    }
  }
  return list[1].split(',').map((id) => id.trim()).filter(Boolean).map((id) => {
    assert.ok(names.has(id), `${id} is in DID_TOOLS but no defineTool({ name }) defines it`);
    return names.get(id);
  });
}

function estimators() {
  const m = read('mcp/src/tools/schemas.ts').match(/export const ESTIMATORS = \[([^\]]*)\]/);
  assert.ok(m, 'ESTIMATORS not found in mcp/src/tools/schemas.ts');
  return [...m[1].matchAll(/"([a-z0-9]+)"/g)].map((x) => x[1]);
}

const TOOLS = registeredTools();
const toolPattern = (name) => new RegExp(`\\b${name}\\b`);

// ## Tool names

test('the README lists exactly the registered tools, with the right count', () => {
  const m = read('README.md').match(/The server exposes (\w+) tools:\s*\n\s*([^\n]+)/);
  assert.ok(m, 'README.md: "The server exposes N tools:" followed by the list was not found');
  assert.equal(asNumber(m[1]), TOOLS.length, `README.md says ${m[1]} tools; the registry has ${TOOLS.length}`);
  const listed = [...m[2].matchAll(/`(did_[a-z_]+)`/g)].map((x) => x[1]);
  assert.deepEqual([...listed].sort(), [...TOOLS].sort(), 'README.md tool list differs from DID_TOOLS');
});

// .gitignore keeps every CLAUDE.md out of git, so a maintainer's local notes in
// skill/CLAUDE.md are checked only where they exist; a fresh clone has none.
const TOOL_MAP_DOCS = ['skill/SKILL.md', 'skill/METHOD_MATRIX.md', 'mcp/README.md'];
const LOCAL_NOTES = 'skill/CLAUDE.md';

test('SKILL.md, the method matrix, the MCP README and any local skill notes document every registered tool', () => {
  const docs = [...TOOL_MAP_DOCS, ...(existsSync(join(ROOT, LOCAL_NOTES)) ? [LOCAL_NOTES] : [])];
  for (const doc of docs) {
    const text = read(doc);
    const missing = TOOLS.filter((name) => !toolPattern(name).test(text));
    assert.deepEqual(missing, [], `${doc} does not mention: ${missing.join(', ')}`);
  }
});

test('the docs name no tool that is not registered', () => {
  const known = new Set(TOOLS);
  const files = [...CURRENT_DOCS, ...STEP_GUIDES, 'workflow/did-pipeline.js'];
  const stray = [];
  for (const file of files) {
    for (const m of read(file).matchAll(/\bdid_[a-z0-9]+(?:_[a-z0-9]+)*\b/g)) {
      if (!known.has(m[0]) && !NOT_TOOLS.has(m[0])) stray.push(`${file}: ${m[0]}`);
    }
  }
  assert.deepEqual([...new Set(stray)], [],
    'Unknown did_* names (a renamed or removed tool?). Fix the doc, or add a non-tool identifier to NOT_TOOLS.');
});

// ## Counts

test('tool counts match the registry', () => {
  // Release notes keep older counts; the latest (largest) claim must be current.
  for (const doc of ['mcp/README.md', 'AGENTS.md']) {
    const counts = [...read(doc).matchAll(/\b(\d+) tools\b/g)].map((x) => Number(x[1]));
    assert.ok(counts.length > 0, `${doc} states no tool count`);
    assert.equal(Math.max(...counts), TOOLS.length,
      `${doc}: the latest tool count is ${Math.max(...counts)}; the registry has ${TOOLS.length}`);
  }
});

test('estimator counts match did_estimate', () => {
  const expected = estimators().length;
  const files = [...CURRENT_DOCS, ...STEP_GUIDES, 'mcp/src/tools/didEstimate.ts'];
  const claim = /\b(?:all|the|up to|of) (one|two|three|four|five|six|seven|eight|nine|ten|\d+) (?:heterogeneity-robust |Step 3 )?estimators\b/gi;
  let seen = 0;
  for (const file of files) {
    for (const m of read(file).matchAll(claim)) {
      seen += 1;
      assert.equal(asNumber(m[1]), expected, `${file}: "${m[0]}", but did_estimate runs ${expected}`);
    }
  }
  assert.ok(seen > 0, 'no estimator-count claim found: the pattern may be out of date');
});

// ## Lock file

test('the lock file carries the release version', () => {
  // mcp/src/paths.test.ts checks plugin.json, SKILL.md and CITATION.cff against
  // mcp/package.json; the lock file is the one manifest it leaves out.
  const expected = JSON.parse(read('mcp/package.json')).version;
  const lock = JSON.parse(read('mcp/package-lock.json'));
  assert.equal(lock.version, expected, `mcp/package-lock.json has ${lock.version}; mcp/package.json has ${expected}`);
  assert.equal(lock.packages?.['']?.version, expected,
    'mcp/package-lock.json packages[""] has another version; run npm install in mcp/');
});

// ## Skill size

// Antigravity CLI's documentation says it cuts a preloaded skill's body at
// 24,000 bytes (docs/other-clients.md covers that client). Move detail to a
// step guide rather than raising this limit.
const SKILL_MAX_BYTES = 24_000;

test('SKILL.md stays under the size other clients load whole', () => {
  const bytes = Buffer.byteLength(read('skill/SKILL.md'), 'utf8');
  assert.ok(bytes <= SKILL_MAX_BYTES,
    `skill/SKILL.md is ${bytes} bytes; keep it under ${SKILL_MAX_BYTES} by moving detail to a step guide`);
});
