// ============================================================================
// did-mcp — did_load_panel tool
// ============================================================================
// Reads a CSV or Parquet panel from disk and registers it as a `panel` handle.
// Caller supplies the column-name schema (id_var, time_var, treat_timing_var,
// plus optional treat_var / outcome_var). The handle carries that schema so
// downstream tools (check, profile, recode, plot) don't need to re-ask.

import { z } from "zod";
import { reserveHandleId } from "../engine/session.js";
import { runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import { columnName } from "./schemas.js";

export const didLoadPanelTool = defineTool({
  name: "did_load_panel",
  description:
    "Step 1: load a CSV or Parquet panel and register it as a `panel` handle. Caller supplies id_var, time_var, treat_timing_var (required) and optional treat_var (for reversal detection) and outcome_var (for plots). Character unit IDs are integer-encoded once; the mapping stays on the handle. Parquet requires the R `arrow` package.",
  inputSchema: z.strictObject({
    path: z
      .string()
      .min(1)
      .describe("Absolute path to a .csv or .parquet file. Parquet requires the R `arrow` package."),
    id_var: columnName("Column name for the unit identifier (e.g. 'countyreal')."),
    time_var: columnName("Column name for the time period (e.g. 'year')."),
    treat_timing_var: columnName(
      "Column name for the treatment-timing / first-treated period (a.k.a. gname; e.g. 'first.treat').",
    ),
    treat_var: columnName(
      "Optional: column name for a binary treatment indicator. Required only if you want did_profile_design to detect treatment reversals.",
    ).optional(),
    outcome_var: columnName(
      "Optional: column name for the outcome variable (e.g. 'lemp'). Needed by did_plot_rollout for outcome-trajectory plots.",
    ).optional(),
  }),
  annotations: ADDITIVE,
  handler: async (input, ctx) =>
    runRTool(ctx, "load_panel", {
      path: input.path,
      id_var: input.id_var,
      time_var: input.time_var,
      treat_timing_var: input.treat_timing_var,
      treat_var: input.treat_var ?? "",
      outcome_var: input.outcome_var ?? "",
      handle_id: reserveHandleId(ctx.store, "panel"),
    }),
});
