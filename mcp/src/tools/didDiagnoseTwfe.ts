// ============================================================================
// did-mcp — did_diagnose_twfe tool
// ============================================================================
// Step 2: run bacondecomp + TwoWayFEWeights on a panel and return a unified
// severity report (MINIMAL / MILD / MODERATE / SEVERE) plus a recommendation.
// If the panel is unbalanced or has >1000 units, bacon is skipped with a
// warning and the tool reports weights only.

import { z } from "zod";
import { reserveHandleId } from "../engine/session.js";
import { definedFields, requireOutcome, requirePanel, runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import { OPTIONAL_OUTCOME, PANEL_ID, columnName } from "./schemas.js";

export const didDiagnoseTwfeTool = defineTool({
  name: "did_diagnose_twfe",
  description:
    "Step 2: diagnose TWFE bias under staggered adoption. Runs Goodman-Bacon decomposition (bacondecomp::bacon) and de Chaisemartin-D'Haultfoeuille weights (TwoWayFEWeights::twowayfeweights) on a panel; returns per-diagnostic severity bands (MINIMAL/MILD/MODERATE/SEVERE), an overall severity, and an action recommendation. Auto-synthesizes a binary treatment indicator from the panel's treat_timing_var when needed. Bacon is skipped on unbalanced or very large panels with a warning. Registers a `twfe_diagnostic` handle.",
  inputSchema: z.strictObject({
    panel_id: PANEL_ID,
    outcome_var: OPTIONAL_OUTCOME,
    // Not defaulted from the panel schema: many panels store treat_var as an
    // ever-treated flag, not the currently-treated indicator bacon needs.
    treat_var: columnName(
      "Binary 0/1 treatment indicator column. If omitted, synthesized from the panel's treat_timing_var as 1{t >= gname & gname > 0}.",
    ).optional(),
    run_bacon: z
      .boolean()
      .optional()
      .describe(
        "Run Goodman-Bacon decomposition. Default true. Auto-skipped on unbalanced or very large (>1000 unit) panels with a warning.",
      ),
    run_weights: z.boolean().optional().describe("Run TwoWayFEWeights negative-weight diagnostic. Default true."),
    weights_type: z
      .enum(["feTR", "feS", "fdTR", "fdS"])
      .optional()
      .describe(
        "Regression type for TwoWayFEWeights: fixed effects + time-varying (feTR, default), fixed effects + constant (feS), first differences + time-varying (fdTR), first differences + constant (fdS).",
      ),
  }),
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    const schema = requirePanel(ctx.store, input.panel_id);
    const outcome = requireOutcome(ctx.toolName, input.outcome_var, schema);
    return runRTool(ctx, "diagnose_twfe", {
      panel_id: input.panel_id,
      handle_id: reserveHandleId(ctx.store, "twfe_diagnostic"),
      id_var: schema.id_var,
      time_var: schema.time_var,
      treat_timing_var: schema.treat_timing_var,
      outcome_var: outcome,
      ...definedFields(input, ["treat_var", "run_bacon", "run_weights", "weights_type"]),
    });
  },
});
