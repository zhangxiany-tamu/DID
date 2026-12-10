// ============================================================================
// did-mcp — did_profile_design tool
// ============================================================================
// Runs profile_did_design on a panel and returns the timing classification +
// routing decision. Registers a `design_profile` handle for downstream tools
// and reporting.

import { z } from "zod";
import { reserveHandleId } from "../engine/session.js";
import { panelColumns, requirePanel, runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import { PANEL_ID } from "./schemas.js";

export const didProfileDesignTool = defineTool({
  name: "did_profile_design",
  description:
    "Step 1: classify panel design as NO_TREATMENT / CANONICAL / STAGGERED and recommend a route (NONE / CANONICAL / STAGGERED / ADVANCED). Returns a `design_profile` handle plus the structured profile (timing, route, cohorts, balance, absorbing, comparison group, etc.).",
  inputSchema: z.strictObject({ panel_id: PANEL_ID }),
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    const schema = requirePanel(ctx.store, input.panel_id);
    return runRTool(ctx, "profile_design", {
      panel_id: input.panel_id,
      ...panelColumns(schema),
      handle_id: reserveHandleId(ctx.store, "design_profile"),
    });
  },
});
