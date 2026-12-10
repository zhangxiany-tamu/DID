// ============================================================================
// did-mcp — did_robustness tool
// ============================================================================
// Reruns a base specification, changing one choice per row: the estimator,
// cs's comparison group, anticipation and estimation method, covariates, the
// clustering level and, on request, the sample without each treated cohort.
// Returns the rows with a summary and creates no handles; the base row equals
// did_estimate with the same arguments (see r/step3_robustness.R). READ_ONLY
// although it can run for minutes: it changes no state, and its scratch
// estimates stay in memory.

import { z } from "zod";
import { ROBUSTNESS_TIMEOUT_MS } from "../config.js";
import { definedFields, panelColumns, requireOutcome, requirePanel, runRTool } from "./common.js";
import { READ_ONLY, defineTool } from "./registry.js";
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

export const ROBUSTNESS_DIMENSIONS = [
  "estimator",
  "control_group",
  "anticipation",
  "covariates",
  "est_method",
  "cluster",
  "drop_cohort",
] as const;

const FORWARDED_OPTIONS = [
  "vary",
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

export const didRobustnessTool = defineTool({
  name: "did_robustness",
  description:
    "Step 3: rerun a base specification, changing one choice per row, and return the rows with a summary. Dimensions: estimator (the other estimators), control_group, anticipation (0 vs 1) and est_method (cs only; est_method only with covariates), covariates (with vs without), cluster (unit level vs the assignment level) and, only when listed in vary, drop_cohort (the sample without each treated cohort). Each row reports the overall ATT, SE, CI, units and clusters, and same_target: whether it estimates the base's treated cohorts at each post-treatment event time (a row without a cohort does not, nor does an anticipation row that leaves out an early cohort). The summary describes the rows that keep the target apart from the others; a row that does not apply is skipped with a reason. The base row equals did_estimate with the same arguments. Fix and report the base specification before reading the grid. Creates no handles.",
  inputSchema: z.strictObject({
    panel_id: PANEL_ID,
    estimator: z.enum(ESTIMATORS).optional().describe("Base estimator. Default 'cs'."),
    vary: z
      .array(z.enum(ROBUSTNESS_DIMENSIONS))
      .min(1)
      .optional()
      .describe("Dimensions to vary. Default: every dimension except drop_cohort."),
    outcome_var: OPTIONAL_OUTCOME,
    xformla_vars: covariateList(
      "Base covariates (cs, sa, did2s, bjs). With covariates, the grid adds a row without them and, for cs, rows for the other est_method values.",
    ).optional(),
    cluster_var: columnName("Base clustering variable. Defaults to the panel's id_var.").optional(),
    control_group: z
      .enum(["nevertreated", "notyettreated"])
      .optional()
      .describe("CS only. Default 'notyettreated'."),
    est_method: z.enum(["dr", "ipw", "reg"]).optional().describe("CS only. Default 'dr'."),
    min_e: eventTime("Restrict each row's event study to event_time >= min_e.").optional(),
    max_e: eventTime("Restrict each row's event study to event_time <= max_e.").optional(),
    weights_var: columnName("Optional sampling-weights column (not staggered).").optional(),
    anticipation: z.int().nonnegative().optional().describe("CS only. Default 0."),
    bstrap: z.boolean().optional().describe("CS only: bootstrap inference. Default true."),
    cband: z.boolean().optional().describe("CS only: uniform confidence band. Default true."),
    base_period: CS_BASE_PERIOD,
    seed: RNG_SEED,
  }),
  timeoutMs: ROBUSTNESS_TIMEOUT_MS,
  annotations: READ_ONLY,
  handler: async (input, ctx) => {
    const schema = requirePanel(ctx.store, input.panel_id);
    const outcome = requireOutcome(ctx.toolName, input.outcome_var, schema);
    return runRTool(ctx, "robustness", {
      panel_id: input.panel_id,
      estimator: input.estimator ?? "cs",
      ...panelColumns(schema),
      outcome_var: outcome,
      xformla_vars: input.xformla_vars ?? [],
      ...definedFields(input, FORWARDED_OPTIONS),
    });
  },
});
