// ============================================================================
// did-mcp — Locate the R bridge script
// ============================================================================

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { MAX_PARENT_LEVELS, findUpward, moduleDir } from "../paths.js";

export const BRIDGE_SCRIPT_ENV = "DID_MCP_BRIDGE_SCRIPT";
const BRIDGE_RELATIVE_PATH = join("r", "bridge.R");

export function locateBridgeScript(startDir: string): string {
  const found = findUpward(startDir, BRIDGE_RELATIVE_PATH);
  if (found) return found;
  throw new Error(
    `Cannot find ${BRIDGE_RELATIVE_PATH} within ${MAX_PARENT_LEVELS} levels above ${startDir}. ` +
      `Set ${BRIDGE_SCRIPT_ENV} to its absolute path.`,
  );
}

/** bridge.R path: $DID_MCP_BRIDGE_SCRIPT, else found above the running module. */
export function defaultBridgeScript(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const override = env[BRIDGE_SCRIPT_ENV]?.trim();
  if (!override) return locateBridgeScript(moduleDir());
  if (!existsSync(override)) {
    throw new Error(`${BRIDGE_SCRIPT_ENV} points to a missing file: ${override}`);
  }
  return resolve(override);
}
