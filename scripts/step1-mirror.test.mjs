// The did-mcp Step 1 R files carry byte-aligned copies of functions from the
// Step 1 guide, so the MCP tools and the R fallback recipes behave the same.
// This test fails when one side changes without the other.
//
// ## Contents
// - [Helpers](#helpers)
// - [Mirrored functions](#mirrored-functions)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GUIDE = "skill/references/did-step-1-treatment-structure.md";

// ## Helpers

const readLines = (relPath) => readFileSync(join(ROOT, relPath), "utf8").split(/\r?\n/);

// Names of the functions defined at column 0 as `name <- function(`.
function definedFunctions(relPath) {
  return readLines(relPath).map((line) => /^([A-Za-z.][A-Za-z0-9._]*) <- function\b/.exec(line)?.[1])
    .filter(Boolean);
}

// The lines from `name <- function(` through the first "}" in column 0; the
// mirrored functions keep their closing brace, and only it, in column 0.
function functionSource(relPath, name) {
  const lines = readLines(relPath);
  const starts = lines.flatMap((line, i) => (line.startsWith(`${name} <- function`) ? [i] : []));
  assert.equal(starts.length, 1, `${name} must be defined exactly once in ${relPath}`);
  const start = starts[0];
  const end = lines.findIndex((line, i) => i > start && line === "}");
  assert.notEqual(end, -1, `${name} has no closing brace in column 0 in ${relPath}`);
  return lines.slice(start, end + 1).join("\n");
}

// ## Mirrored functions

const MIRRORS = [
  ["mcp/r/step1_profile.R", ["profile_did_design", "assignment_levels", "assignment_level_note"]],
  ["mcp/r/step1_checks.R", [
    "check_panel_uniqueness",
    "check_timing_consistency",
    "check_panel_balance",
    "check_sentinel_values",
    "check_already_treated",
    "check_future_treatment",
  ]],
  ["mcp/r/step1_recode.R", [
    "generated_never_treated_rows",
    "never_treated_rows",
    "recode_never_treated",
  ]],
];

test("every function defined in both an R file and the guide is mirrored", () => {
  const guide = new Set(definedFunctions(GUIDE));
  for (const [file, names] of MIRRORS) {
    const shared = definedFunctions(file).filter((name) => guide.has(name));
    assert.deepEqual([...shared].sort(), [...names].sort(), file);
  }
});

for (const [file, names] of MIRRORS) {
  for (const name of names) {
    test(`${name} in ${file} matches the Step 1 guide`, () => {
      assert.equal(functionSource(file, name), functionSource(GUIDE, name));
    });
  }
}
