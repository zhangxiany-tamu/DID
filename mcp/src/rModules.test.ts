// ============================================================================
// R modules share one global environment
// ============================================================================
// bridge.R sources every module into the same environment, and a replay
// sources the same files with replay_runner.R, so a name assigned at the top
// level of two modules silently takes the value sourced last. That broke
// did_robustness once: its ci_excludes_zero(row) was replaced by
// step5_sensitivity.R's ci_excludes_zero(lb, ub). Test scripts that source a
// subset of the modules cannot see such a clash; this check reads every module.

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const R_DIR = join(dirname(dirname(fileURLToPath(import.meta.url))), "r");
// A standalone script, run with Rscript and never sourced with the modules
// (the replay export leaves it out too).
const STANDALONE = new Set(["install_packages.R"]);
// A top-level assignment: a function or a constant.
const TOP_LEVEL_NAME = /^([A-Za-z.][A-Za-z0-9._]*)\s*(?:<-|=)/gm;

/** Module names by top-level name, for every name assigned in more than one module. */
function duplicateDefinitions(sources: ReadonlyMap<string, string>): Record<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const [file, text] of sources) {
    const names = new Set([...text.matchAll(TOP_LEVEL_NAME)].map((match) => match[1]));
    for (const name of names) owners.set(name, [...(owners.get(name) ?? []), file]);
  }
  return Object.fromEntries([...owners].filter(([, files]) => files.length > 1));
}

function readModules(): Map<string, string> {
  const files = readdirSync(R_DIR).filter((name) => name.endsWith(".R") && !STANDALONE.has(name)).sort();
  return new Map(files.map((file) => [file, readFileSync(join(R_DIR, file), "utf-8")]));
}

describe("R modules", () => {
  it("assign each top-level name in one module only", () => {
    const modules = readModules();
    expect(modules.has("bridge.R") && modules.has("step3_robustness.R")).toBe(true);
    expect(duplicateDefinitions(modules)).toEqual({});
  });

  it("would report a function or constant assigned in two modules", () => {
    const sources = new Map([
      ["a.R", "helper <- function(r) r\nLIMIT <- 5L\nonly_a <- function() 1\nonly_a <- function() 2\n"],
      ["b.R", "helper = function(lb, ub) lb\nLIMIT <- 10L\n  nested <- function() 2\n"],
    ]);
    expect(duplicateDefinitions(sources)).toEqual({ helper: ["a.R", "b.R"], LIMIT: ["a.R", "b.R"] });
  });
});
