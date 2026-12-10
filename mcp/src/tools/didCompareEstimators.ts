// ============================================================================
// did-mcp — did_compare_estimators tool
// ============================================================================
// Runs several Step 3 estimators on the same panel and returns parallel
// standardized envelopes plus a wide comparison table keyed on event_time.
// Each estimator also produces its own `estimate` handle.

import { z } from "zod";
import { LONG_TOOL_TIMEOUT_MS } from "../config.js";
import { reserveHandleId } from "../engine/session.js";
import { definedFields, panelColumns, requireOutcome, requirePanel, runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import { CS_BASE_PERIOD, ESTIMATORS, PANEL_ID, RNG_SEED, columnName, covariateList, eventTime } from "./schemas.js";

export const didCompareEstimatorsTool = defineTool({
  name: "did_compare_estimators",
  description:
    "Step 3: run several Step 3 estimators on the same panel and return parallel standardized envelopes plus a wide comparison table keyed on event_time. Each estimator produces its own `estimate` handle. Covariate support, overall-ATT definitions, base_period and seed match did_estimate (bjs and did2s report their package's static ATT; staggered rejects covariates; CS uses base_period='universal' by default).",
  inputSchema: z.strictObject({
    panel_id: PANEL_ID,
    estimators: z
      .array(z.enum(ESTIMATORS))
      .min(1)
      .describe("Non-empty subset of {cs, sa, bjs, did2s, staggered}."),
    outcome_var: columnName("Outcome column. Defaults to the panel schema's outcome_var.").optional(),
    xformla_vars: covariateList(
      "Optional covariate column names (cs, sa, did2s, bjs; rejected by staggered).",
    ).optional(),
    cluster_var: columnName("Clustering variable. Defaults to the panel's id_var.").optional(),
    min_e: eventTime("Restrict event studies to event_time >= min_e.").optional(),
    max_e: eventTime("Restrict event studies to event_time <= max_e.").optional(),
    stop_on_error: z
      .boolean()
      .optional()
      .describe(
        "If true, abort the whole comparison on the first estimator failure. Default false (collect errors).",
      ),
    base_period: CS_BASE_PERIOD,
    seed: RNG_SEED,
  }),
  timeoutMs: LONG_TOOL_TIMEOUT_MS,
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    const schema = requirePanel(ctx.store, input.panel_id);
    const outcome = requireOutcome(ctx.toolName, input.outcome_var, schema);
    return runRTool(ctx, "compare_estimators", {
      panel_id: input.panel_id,
      estimators: input.estimators,
      handle_ids: input.estimators.map(() => reserveHandleId(ctx.store, "estimate")),
      ...panelColumns(schema),
      outcome_var: outcome,
      xformla_vars: input.xformla_vars ?? [],
      ...definedFields(input, ["cluster_var", "min_e", "max_e", "stop_on_error", "base_period", "seed"]),
    });
  },
});
