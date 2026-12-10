// ============================================================================
// did-mcp — did_drdid tool
// ============================================================================
// Standalone doubly-robust DiD (DRDID::drdid) for a two-period panel slice.
// Complements did_estimate (which wraps the 5 staggered-DiD estimators); DRDID
// is the right tool when you have a single pre/post pair with explicit
// covariates and want doubly-robust inference without the full
// Callaway-Sant'Anna machinery.

import { z } from "zod";
import { reserveHandleId } from "../engine/session.js";
import { definedFields, panelColumns, requireOutcome, requirePanel, runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import { PANEL_ID, RNG_SEED, columnName, covariateList } from "./schemas.js";

const FORWARDED_OPTIONS = [
  "treated_var",
  "est_method",
  "time_values",
  "panel",
  "weights_var",
  "boot",
  "nboot",
  "seed",
] as const;

export const didDrdidTool = defineTool({
  name: "did_drdid",
  description:
    "Standalone doubly-robust DiD (DRDID::drdid) for a two-period panel slice with explicit covariates. Complements did_estimate: use when you have exactly one pre/post pair and want doubly-robust inference without the full Callaway-Sant'Anna machinery. Registers an `estimate` handle.",
  inputSchema: z.strictObject({
    panel_id: PANEL_ID,
    outcome_var: columnName("Outcome column. Defaults to the panel's outcome_var.").optional(),
    treated_var: columnName(
      "Column with a 1-if-eventually-treated indicator (time-invariant within unit). If omitted, synthesized from the panel's treat_timing_var as 1{gname > 0 & is.finite(gname)}.",
    ).optional(),
    xformla_vars: covariateList("Covariate column names.").optional(),
    est_method: z
      .enum(["imp", "ipw", "reg", "trad", "dr"])
      .optional()
      .describe(
        "Estimation method: imp (improved doubly-robust, DEFAULT), ipw (inverse-probability weighting), reg (outcome regression), trad (traditional DR). 'dr' is a legacy alias for 'imp' — DRDID >=1.2 renamed it.",
      ),
    time_values: z
      .array(z.number())
      .length(2)
      .optional()
      .describe("Pre/post time values [pre, post]. Required when the panel has more than 2 time values."),
    panel: z
      .boolean()
      .optional()
      .describe("Treat the data as panel (default true) vs. repeated cross-section."),
    weights_var: columnName("Optional sampling-weights column.").optional(),
    boot: z.boolean().optional().describe("Bootstrap CI. Default false."),
    nboot: z.int().positive().optional().describe("Bootstrap iterations. Default 999."),
    seed: RNG_SEED.describe(
      "Optional RNG seed for the bootstrap (boot: true). Default 20260101, so reruns agree; the seed used is reported as metadata.seed_used.",
    ),
  }),
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    const schema = requirePanel(ctx.store, input.panel_id);
    const outcome = requireOutcome(ctx.toolName, input.outcome_var, schema);
    return runRTool(ctx, "drdid", {
      panel_id: input.panel_id,
      handle_id: reserveHandleId(ctx.store, "estimate"),
      ...panelColumns(schema),
      outcome_var: outcome,
      xformla_vars: input.xformla_vars ?? [],
      ...definedFields(input, FORWARDED_OPTIONS),
    });
  },
});
