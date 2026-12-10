// ============================================================================
// did-mcp — Server identity reported to MCP clients
// ============================================================================
// The version is read from mcp/package.json at startup, so the two cannot
// drift. The file is found by walking up from the running module, which works
// from src/, dist/ and bundle/ (all directly below mcp/).

import { readFileSync } from "node:fs";
import { MAX_PARENT_LEVELS, findUpward, moduleDir } from "./paths.js";

export const SERVER_NAME = "did-mcp";

type PackageManifest = { readonly name?: unknown; readonly version?: unknown };

function readManifest(path: string): PackageManifest {
  return JSON.parse(readFileSync(path, "utf-8")) as PackageManifest;
}

function isServerManifest(path: string): boolean {
  try {
    return readManifest(path).name === SERVER_NAME;
  } catch (error) {
    console.error(`[did-mcp] skipping unreadable ${path}: ${(error as Error).message}`);
    return false;
  }
}

export function readServerVersion(startDir: string = moduleDir()): string {
  const manifest = findUpward(startDir, "package.json", isServerManifest);
  if (!manifest) {
    throw new Error(
      `Cannot find the ${SERVER_NAME} package.json within ${MAX_PARENT_LEVELS} levels above ${startDir}; ` +
        "run the server from the repository's mcp/ directory layout.",
    );
  }
  const { version } = readManifest(manifest);
  if (typeof version !== "string" || version.length === 0) {
    throw new Error(`${manifest} has no "version" string`);
  }
  return version;
}
