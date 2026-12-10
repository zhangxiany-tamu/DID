// ============================================================================
// did-mcp — did_report tool
// ============================================================================
// Walks the session's handles and renders a markdown report covering every
// step the session touched (Step 1 panel/profile → Step 2 TWFE diagnostic
// → Step 3 estimates → Step 4 power → Step 5 sensitivity). Writes the .md
// to disk and registers a `report` handle whose schema carries the path.

import { z } from "zod";
import { listHandles, reserveHandleId } from "../engine/session.js";
import { runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";

export const didReportTool = defineTool({
  name: "did_report",
  description:
    "Generate a markdown narrative report covering every step present in the current session: panel + design profile (Step 1), TWFE diagnostics (Step 2), estimates and event studies (Step 3), power analysis (Step 4), and HonestDiD sensitivity (Step 5). Writes the .md to disk; registers a `report` handle whose schema carries the file path.",
  inputSchema: z.strictObject({
    include_ids: z
      .array(z.string().min(1))
      .optional()
      .describe("Optional subset of handle ids to include. Default: every handle currently in the session store."),
  }),
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    // The TS-side handle type map lets the R renderer pick the canonical kind
    // (panel / design_profile / estimate / ...) without guessing from R class.
    const handleTypes = Object.fromEntries(listHandles(ctx.store).map((h) => [h.id, h.type]));
    const includeIds = input.include_ids?.length ? { include_ids: input.include_ids } : {};
    return runRTool(ctx, "report", {
      handle_id: reserveHandleId(ctx.store, "report"),
      handle_types: handleTypes,
      ...includeIds,
    });
  },
});
