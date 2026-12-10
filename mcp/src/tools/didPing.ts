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
    "Smoke test for the DID MCP server. Round-trips a message through the R bridge and returns R version, jsonlite version, worker package provenance, and an echo of the input. Use this to verify the server and R bridge are wired correctly.",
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
    return successResult({
      pong: true,
      activeWorkerId: response.workerId,
      bridge: response.result,
    });
  },
});
