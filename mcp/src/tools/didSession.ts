// ============================================================================
// did-mcp — did_session tool
// ============================================================================
// Inspect or manage the active session: list handles, inspect one by ID,
// drop one (frees the R-side object, its snapshot AND the TS handle), or
// show worker pool status.

import { z } from "zod";
import { dropHandle, getHandle, listHandles } from "../engine/session.js";
import { type DidToolResult, errorResult, successResult } from "../types.js";
import { type ToolContext, rErrorResult } from "./common.js";
import { defineTool } from "./registry.js";

function listSession(ctx: ToolContext): DidToolResult {
  const handles = listHandles(ctx.store).map((h) => ({
    id: h.id,
    type: h.type,
    rClass: h.rClass,
    persistenceClass: h.persistenceClass,
    sizeBytes: h.sizeBytes,
    summary: h.summary,
    createdBy: h.createdBy,
  }));
  return successResult({
    sessionId: ctx.store.getState().sessionId,
    handleCount: handles.length,
    handles,
  });
}

async function dropFromSession(ctx: ToolContext, id: string): Promise<DidToolResult> {
  if (!getHandle(ctx.store, id)) return errorResult(`handle '${id}' not found`);
  // Free the R-side object before dropping the TS handle; an R failure is
  // reported, not swallowed.
  const response = await ctx.pool.call("drop_object", { handle: id }, {
    timeoutMs: ctx.timeoutMs,
    createdBy: ctx.toolName,
  });
  if (response.error) return rErrorResult(response.error);
  const freedInR = (response.result as { freed?: boolean } | undefined)?.freed ?? false;
  return successResult({ dropped: id, freedInR, droppedInTs: dropHandle(ctx.store, id) });
}

export const didSessionTool = defineTool({
  name: "did_session",
  description:
    "Inspect or manage the active DID analysis session. Actions: 'list' (all handles), 'inspect' (one handle by id), 'drop' (free both the R-side object AND remove the TypeScript handle, so the memory is reclaimed), 'status' (worker pool state). Handles are the outputs of other did_* tools (panel_1, estimate_1, etc.).",
  inputSchema: z.strictObject({
    action: z
      .enum(["list", "inspect", "drop", "status"])
      .describe(
        "list: show all handles. inspect: show one handle by id. drop: free the R object AND remove the handle. status: show worker pool state.",
      ),
    id: z.string().min(1).optional().describe("Handle id (e.g. 'panel_1'). Required for inspect and drop."),
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: async (input, ctx) => {
    switch (input.action) {
      case "list":
        return listSession(ctx);
      case "inspect": {
        if (!input.id) return errorResult("id is required for inspect");
        const handle = getHandle(ctx.store, input.id);
        return handle ? successResult(handle) : errorResult(`handle '${input.id}' not found`);
      }
      case "drop":
        if (!input.id) return errorResult("id is required for drop");
        return dropFromSession(ctx, input.id);
      case "status":
        return successResult({
          sessionId: ctx.store.getState().sessionId,
          handleCount: ctx.store.getState().handles.size,
          pool: ctx.pool.getStatus(),
        });
    }
  },
});
