// ============================================================================
// did-mcp — did_plot_rollout tool
// ============================================================================
// Renders the panelView treatment-rollout heatmap and/or outcome-trajectory
// plot to PNG files on disk. Each rendered plot becomes a `plot` handle whose
// schema carries the file path. Pulls column names from the panel handle.

import { z } from "zod";
import { reserveHandleId } from "../engine/session.js";
import { ToolInputError, definedFields, requirePanel, runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import { PANEL_ID, columnName, positiveInches } from "./schemas.js";

export const didPlotRolloutTool = defineTool({
  name: "did_plot_rollout",
  description:
    "Step 1: render panelView treatment-rollout heatmap and/or outcome trajectories to PNG. plot_type in {rollout, outcome, both}. Returns `plot` handle(s) whose schema carries the PNG path on disk.",
  inputSchema: z.strictObject({
    panel_id: PANEL_ID,
    plot_type: z
      .enum(["rollout", "outcome", "both"])
      .optional()
      .describe(
        "rollout = treatment status heatmap (by.timing=TRUE). outcome = trajectories by treatment status (by.group=TRUE). both = render both (default).",
      ),
    outcome_var: columnName(
      "Outcome column to plot. Defaults to the panel handle's outcome_var. Required when plot_type != 'rollout'.",
    ).optional(),
    title: z.string().optional().describe("Optional override for the plot title."),
    width: positiveInches("PNG width in inches (default 10).").optional(),
    height: positiveInches("PNG height in inches (default 6).").optional(),
  }),
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    const schema = requirePanel(ctx.store, input.panel_id);
    const plotType = input.plot_type ?? "both";
    const outcomeVar = input.outcome_var ?? schema.outcome_var ?? "";
    if (plotType !== "rollout" && !outcomeVar) {
      throw new ToolInputError(
        "did_plot_rollout: outcome_var is required for plot_type 'outcome' or 'both'. Pass it in, or re-load the panel with outcome_var set.",
      );
    }
    return runRTool(ctx, "plot_rollout", {
      panel_id: input.panel_id,
      plot_type: plotType,
      id_var: schema.id_var,
      time_var: schema.time_var,
      treat_timing_var: schema.treat_timing_var,
      outcome_var: outcomeVar,
      ...definedFields(input, ["title", "width", "height"]),
      ...(plotType !== "outcome" ? { handle_id_rollout: reserveHandleId(ctx.store, "plot") } : {}),
      ...(plotType !== "rollout" ? { handle_id_outcome: reserveHandleId(ctx.store, "plot") } : {}),
    });
  },
});
