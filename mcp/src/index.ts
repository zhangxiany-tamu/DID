#!/usr/bin/env node
// ============================================================================
// did-mcp — Entry Point
// ============================================================================
// Environment: R_PATH, DID_MCP_RECYCLE_AFTER_CALLS, DID_MCP_TIMEOUT_MS and
// DID_MCP_TIMEOUT_<TOOL>_MS (see src/config.ts).

import { readServerConfig } from "./config.js";
import { startServer } from "./server.js";

async function main(): Promise<void> {
  await startServer(readServerConfig(process.env));
}

main().catch((err: unknown) => {
  console.error("Failed to start did-mcp server:", err instanceof Error ? err.message : err);
  process.exit(1);
});
