// ============================================================================
// did-mcp — did_plot tool
// ============================================================================
// Generic plot for Step 3+ artifacts. Auto-picks the plot kind from the
// source handle's type:
//   * event_study → point + 95% CI event plot
//   * honest_result → robust CIs vs M, with the original CI as a backdrop
// Returns a `plot` handle whose schema carries the PNG path.

import { z } from "zod";
import { reserveHandleId } from "../engine/session.js";
import { definedFields, requireHandle, runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import { handleId, positiveInches, unitInterval } from "./schemas.js";

export const didPlotTool = defineTool({
  name: "did_plot",
  description:
    "Render an event-study plot (from an `event_study` handle: point estimates with 95% CI) or a HonestDiD sensitivity plot (from an `honest_result` handle: robust CIs vs M with the original CI as backdrop). Auto-detects which plot kind to draw from the source handle's type. Writes PNG to disk; registers a `plot` handle whose schema carries the file path.",
  inputSchema: z.strictObject({
    source_id: handleId(
      "Handle id of an event_study (e.g. 'event_study_1') or an honest_result (e.g. 'honest_result_1'). Plot kind is inferred from the handle type.",
    ),
    title: z.string().optional().describe("Optional plot title override."),
    xlab: z.string().optional().describe("Optional x-axis label."),
    ylab: z.string().optional().describe("Optional y-axis label."),
    width: positiveInches("PNG width in inches (default 8).").optional(),
    height: positiveInches("PNG height in inches (default 5).").optional(),
    alpha: unitInterval("Significance level for error bars (event_study only). Default 0.05.").optional(),
  }),
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    requireHandle(ctx.store, input.source_id, ["event_study", "honest_result"], "source");
    return runRTool(ctx, "plot", {
      source_id: input.source_id,
      handle_id: reserveHandleId(ctx.store, "plot"),
      ...definedFields(input, ["title", "xlab", "ylab", "width", "height", "alpha"]),
    });
  },
});
