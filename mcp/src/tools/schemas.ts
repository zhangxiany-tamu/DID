// ============================================================================
// did-mcp — Shared zod fragments for tool input schemas
// ============================================================================

import { z } from "zod";

/** Largest seed R's set.seed() accepts as an integer. */
export const R_INT_MAX = 2_147_483_647;

export const ESTIMATORS = ["cs", "sa", "bjs", "did2s", "staggered"] as const;

export function handleId(description: string) {
  return z.string().min(1).describe(description);
}

export function columnName(description: string) {
  return z.string().min(1).describe(description);
}

export const PANEL_ID = handleId("Handle id of a panel (e.g. 'panel_1') from did_load_panel.");

export const EVENT_STUDY_ID = handleId(
  "Handle id of an event_study (e.g. 'event_study_1') from did_extract_event_study.",
);

/** Callaway-Sant'Anna base period, shared by did_estimate and did_compare_estimators. */
export const CS_BASE_PERIOD = z
  .enum(["universal", "varying"])
  .default("universal")
  .describe(
    "CS only. 'universal' (default) normalizes every pre-period estimate against e=-1, as HonestDiD and pretrends require; 'varying' reports period-to-period pre-period changes.",
  );

/** RNG seed for random draws (bootstrap, randomized integrals), shared by the tools that make them. */
export const RNG_SEED = z
  .int()
  .min(-R_INT_MAX)
  .max(R_INT_MAX)
  .optional()
  .describe("Optional RNG seed for bootstrap inference. The seed used is reported as metadata.seed_used.");

export const OPTIONAL_OUTCOME = columnName(
  "Outcome column (yname). Defaults to the panel schema's outcome_var.",
).optional();

export function covariateList(description: string) {
  return z.array(z.string().min(1)).describe(description);
}

export function eventTime(description: string) {
  return z.int().describe(description);
}

export function positiveInches(description: string) {
  return z.number().positive().describe(description);
}

/** Exclusive (0, 1), e.g. a power or significance level. */
export function unitInterval(description: string) {
  return z.number().gt(0).lt(1).describe(description);
}
