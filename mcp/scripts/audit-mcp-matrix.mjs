#!/usr/bin/env node
// ============================================================================
// did-mcp — MCP audit matrix
// ============================================================================
// Runs all 16 did_* tools on each DID Examples dataset and records a
// PASS/FAIL cell per tool, scored against the shared benchmark table in
// scripts/did-examples-lib.mjs. Writes
//   mcp/validation-output/audit-mcp-matrix-<RUN_ID>.{md,json}
// after every dataset and at the end, including when the run fails part-way.
// Run with --help for options (--examples-dir, --scenario, --server, ...).

import { main } from "./lib/audit-cli.mjs";

main({
  script: "audit-mcp-matrix.mjs",
  title: "did-mcp 16-tool audit matrix",
  reportPrefix: "audit-mcp-matrix",
}).then((code) => {
  process.exitCode = code;
}, (error) => {
  console.error(`FAIL: ${error.stack ?? error.message}`);
  process.exitCode = 1;
});
