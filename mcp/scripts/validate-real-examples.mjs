#!/usr/bin/env node
// ============================================================================
// did-mcp — Real-data validation (npm run validate:real)
// ============================================================================
// Same checks as audit-mcp-matrix.mjs (one shared engine in lib/), reported
// as mcp/validation-output/real-datasets-<RUN_ID>.{md,json}. Use
// --scenario NAME to validate one dataset. Run with --help for options.

import { main } from "./lib/audit-cli.mjs";

main({
  script: "validate-real-examples.mjs",
  title: "did-mcp real-data validation",
  reportPrefix: "real-datasets",
}).then((code) => {
  process.exitCode = code;
}, (error) => {
  console.error(`FAIL: ${error.stack ?? error.message}`);
  process.exitCode = 1;
});
