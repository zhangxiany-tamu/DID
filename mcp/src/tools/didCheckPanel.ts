// ============================================================================
// did-mcp — did_check_panel tool
// ============================================================================
// Runs the six panel integrity checks (uniqueness, timing consistency,
// balance, sentinels, already-treated, future-treatment) on a loaded panel
// and returns a structured report. Pulls column-name schema from the panel
// handle; no new handles created.

import { z } from "zod";
import { requirePanel, runRTool } from "./common.js";
import { READ_ONLY, defineTool } from "./registry.js";
import { PANEL_ID } from "./schemas.js";

export const didCheckPanelTool = defineTool({
  name: "did_check_panel",
  description:
    "Step 1: run six panel integrity checks on a `panel` handle — uniqueness, treatment-timing consistency, balance, sentinel values, already-treated-before-sample, and future-treatment. Returns a structured report with overall_ok flag.",
  inputSchema: z.strictObject({ panel_id: PANEL_ID }),
  annotations: READ_ONLY,
  handler: async (input, ctx) => {
    const schema = requirePanel(ctx.store, input.panel_id);
    return runRTool(ctx, "check_panel", {
      panel_id: input.panel_id,
      id_var: schema.id_var,
      time_var: schema.time_var,
      treat_timing_var: schema.treat_timing_var,
    });
  },
});
