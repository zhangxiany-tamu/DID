// ============================================================================
// did-mcp — did_estimate tool
// ============================================================================
// Runs one of five Step 3 estimators (cs / sa / bjs / did2s / staggered) on a
// loaded panel and registers the raw R object as an `estimate` handle. Reads
// column names from the panel handle schema. Never-treated coding is converted
// per estimator inside R (see step3_common.R::coerce_never_treated_for_estimator).

import { z } from "zod";
import { ESTIMATE_TIMEOUT_MS } from "../config.js";
import { reserveHandleId } from "../engine/session.js";
import { definedFields, panelColumns, requireOutcome, requirePanel, runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import {
  CS_BASE_PERIOD,
  ESTIMATORS,
  OPTIONAL_OUTCOME,
  PANEL_ID,
  RNG_SEED,
  columnName,
  covariateList,
  eventTime,
} from "./schemas.js";

const FORWARDED_OPTIONS = [
  "cluster_var",
  "control_group",
  "est_method",
  "min_e",
  "max_e",
  "weights_var",
  "anticipation",
  "bstrap",
  "cband",
  "base_period",
  "seed",
] as const;

export const didEstimateTool = defineTool({
  name: "did_estimate",
  description:
    "Step 3: run one of five heterogeneity-robust estimators on a panel. estimator in {cs, sa, bjs, did2s, staggered}. Never-treated coding is auto-converted per estimator. Covariates (xformla_vars) are supported by cs, sa, did2s and bjs (time-invariant covariates enter interacted with time) and rejected by staggered. The overall ATT for bjs and did2s is each package's static ATT. CS uses base_period='universal' by default so pre-period estimates are relative to e=-1 (required by Steps 4-5). Returns a standardized envelope (overall ATT + event study + metadata) and registers an `estimate` handle.",
  inputSchema: z.strictObject({
    panel_id: PANEL_ID,
    estimator: z
      .enum(ESTIMATORS)
      .describe(
        "Which estimator to run: cs (Callaway-Sant'Anna, did), sa (Sun-Abraham, fixest), bjs (Borusyak-Jaravel-Spiess, didimputation), did2s (Gardner two-stage), staggered (Roth-Sant'Anna).",
      ),
    outcome_var: OPTIONAL_OUTCOME,
    xformla_vars: covariateList(
      "Optional covariate column names. Supported by cs, sa, did2s and bjs (time-invariant covariates enter interacted with time); rejected by staggered.",
    ).optional(),
    cluster_var: columnName("Clustering variable. Defaults to the panel's id_var.").optional(),
    control_group: z
      .enum(["nevertreated", "notyettreated"])
      .optional()
      .describe("CS only. Default 'notyettreated'."),
    est_method: z.enum(["dr", "ipw", "reg"]).optional().describe("CS only. Default 'dr'."),
    min_e: eventTime("Restrict the event study to event_time >= min_e.").optional(),
    max_e: eventTime("Restrict the event study to event_time <= max_e.").optional(),
    weights_var: columnName(
      "Optional sampling-weights column. Not supported for estimator='staggered'.",
    ).optional(),
    anticipation: z.int().nonnegative().optional().describe("CS only: number of anticipation periods. Default 0."),
    bstrap: z.boolean().optional().describe("CS only: use bootstrap inference. Default true."),
    cband: z.boolean().optional().describe("CS only: uniform confidence band. Default true."),
    base_period: CS_BASE_PERIOD,
    seed: RNG_SEED,
  }),
  timeoutMs: ESTIMATE_TIMEOUT_MS,
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    const schema = requirePanel(ctx.store, input.panel_id);
    const outcome = requireOutcome(ctx.toolName, input.outcome_var, schema);
    return runRTool(ctx, "estimate", {
      panel_id: input.panel_id,
      handle_id: reserveHandleId(ctx.store, "estimate"),
      estimator: input.estimator,
      ...panelColumns(schema),
      outcome_var: outcome,
      xformla_vars: input.xformla_vars ?? [],
      ...definedFields(input, FORWARDED_OPTIONS),
    });
  },
});
