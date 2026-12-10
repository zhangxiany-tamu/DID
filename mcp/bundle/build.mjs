// ============================================================================
// did-mcp — Build bundle/did-mcp.mjs (npm run bundle)
// ============================================================================
// One ESM file with the MCP SDK and zod inlined, so a Claude Code plugin can
// run `node mcp/bundle/did-mcp.mjs` without `npm install`. The server still
// reads ../package.json (version) and ../r/bridge.R at run time, so the
// bundle must stay in mcp/bundle/. Uses esbuild's JS API rather than its
// CLI shim, which some synced folders leave without execute permission.

import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BUNDLE_DIR = dirname(fileURLToPath(import.meta.url));
const MCP_DIR = dirname(BUNDLE_DIR);

try {
  await build({
    entryPoints: [join(MCP_DIR, "src", "index.ts")],
    outfile: join(BUNDLE_DIR, "did-mcp.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    legalComments: "eof",
    logLevel: "info",
  });
} catch (error) {
  console.error(`bundle failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
