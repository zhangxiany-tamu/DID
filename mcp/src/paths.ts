// ============================================================================
// did-mcp — Locate files of the mcp/ directory from the running module
// ============================================================================
// The server runs from src/ (vitest/tsx), dist/ (tsc) or bundle/ (esbuild
// single file), always somewhere below mcp/, so walking up from the running
// module finds mcp/package.json and mcp/r/bridge.R in every layout.

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_PARENT_LEVELS = 4;

/** Directory of the module that contains this code (the bundle, once bundled). */
export function moduleDir(): string {
  return dirname(fileURLToPath(import.meta.url));
}

/**
 * First `<dir>/<relativePath>` that exists and passes `accept`, for `dir` =
 * `startDir` and up to MAX_PARENT_LEVELS parents; undefined if none does.
 */
export function findUpward(
  startDir: string,
  relativePath: string,
  accept: (path: string) => boolean = () => true,
): string | undefined {
  let dir = resolve(startDir);
  for (let level = 0; level <= MAX_PARENT_LEVELS; level++) {
    const candidate = join(dir, relativePath);
    if (existsSync(candidate) && accept(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}
