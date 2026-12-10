// ============================================================================
// did-mcp — did_recode_never_treated tool
// ============================================================================
// Unifies never-treated coding (0 / NA / Inf / max_plus_10) so the panel can
// be passed to the estimator that expects that convention. Returns a new
// `panel` handle; the source panel is unchanged.

import { z } from "zod";
import { reserveHandleId } from "../engine/session.js";
import { requireHandle, runRTool, ToolInputError } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import { PANEL_ID } from "./schemas.js";

export const didRecodeNeverTreatedTool = defineTool({
  name: "did_recode_never_treated",
  description:
    "Step 1: convert never-treated coding between conventions (zero / na / inf / max_plus_10) to match a target estimator (CS / SA / staggered / BJS). Returns a new `panel` handle; the source is unchanged.",
  inputSchema: z.strictObject({
    panel_id: PANEL_ID,
    target: z
      .enum(["zero", "na", "inf", "max_plus_10"])
      .describe(
        "Target encoding for never-treated units. zero=CS/BJS; inf=SA (fixest::sunab)/staggered; na=generic missing-value coding. max_plus_10 is a legacy finite sentinel beyond observed time (not needed by BJS); its identity is preserved within MCP handles, not CSV exports.",
      ),
  }),
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    const schema = requireHandle(ctx.store, input.panel_id, ["panel"], "panel").schema ?? {};
    if (!schema.treat_timing_var) {
      throw new ToolInputError(`panel '${input.panel_id}' is missing treat_timing_var in its schema.`);
    }
    return runRTool(ctx, "recode_never_treated", {
      panel_id: input.panel_id,
      target: input.target,
      handle_id: reserveHandleId(ctx.store, "panel"),
      id_var: schema.id_var ?? "",
      time_var: schema.time_var ?? "",
      treat_timing_var: schema.treat_timing_var,
      treat_var: schema.treat_var ?? "",
      outcome_var: schema.outcome_var ?? "",
    });
  },
});
