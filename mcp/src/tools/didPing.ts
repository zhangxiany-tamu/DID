// ============================================================================
// did-mcp — did_ping tool
// ============================================================================
// Smoke test: round-trips through the R bridge and returns { pong: true,
// r_version, jsonlite_version, echo }. Use to verify the MCP and R bridge are
// wired correctly before running substantive DID tools.

import { z } from "zod";
import { successResult } from "../types.js";
import { rErrorResult } from "./common.js";
import { READ_ONLY, defineTool } from "./registry.js";

export const didPingTool = defineTool({
  name: "did_ping",
  description:
    "Setup check and smoke test for the DID MCP server. Round-trips a message through the R bridge and returns the R version, jsonlite version, worker package provenance, an echo of the input, and `setup`: whether every required R package is installed (ready), the missing required and optional packages, and install_command, the exact Rscript command that installs them with this server's own copy of install_packages.R. Call it first, and show the user install_command when ready is false.",
  inputSchema: z.strictObject({
    echo: z.string().optional().describe("Optional string echoed back verbatim by the R bridge."),
  }),
  annotations: READ_ONLY,
  handler: async (input, ctx) => {
    const response = await ctx.pool.call(
      "ping",
      { echo: input.echo ?? "" },
      { timeoutMs: ctx.timeoutMs, createdBy: ctx.toolName },
    );
    if (response.error) return rErrorResult(response.error);
    const bridge = response.result as Record<string, unknown> | undefined;
    return successResult({
      pong: true,
      activeWorkerId: response.workerId,
      setup: bridge?.setup,
      bridge,
    });
  },
});
