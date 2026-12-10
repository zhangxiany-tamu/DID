// ============================================================================
// did-mcp — did_power_analysis tool
// ============================================================================
// Takes an `event_study` handle and answers "what linear pre-trend slope would
// we detect with power P?" via pretrends::slope_for_power, for each requested
// target power. Optionally runs pretrends::pretrends(deltatrue) when the user
// supplies a hypothesized trend. Returns a `power_result` handle.

import { z } from "zod";
import { reserveHandleId } from "../engine/session.js";
import { definedFields, requireHandle, runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import { EVENT_STUDY_ID, RNG_SEED, eventTime, unitInterval } from "./schemas.js";

export const didPowerAnalysisTool = defineTool({
  name: "did_power_analysis",
  description:
    "Step 4: pretrends power analysis. Takes an `event_study` handle; returns the linear pre-trend slope detectable at each target power (default 0.5 and 0.8) via pretrends::slope_for_power, in outcome units per period. Each slope also carries implied_bias, the bias that trend would cause in the target parameter if it continued after treatment, and bias_ratio, that bias as a share of the target's estimate; the target is chosen as in did_honest_sensitivity and returned in `target`, with `notes` when it leaves out post event times an event window (max_e) cut, so it is not the overall ATT, or when the default falls back to equal weights. Optionally runs pretrends() if `deltatrue` is supplied. Registers a `power_result` handle.",
  inputSchema: z.strictObject({
    event_study_id: EVENT_STUDY_ID,
    target_powers: z
      .array(unitInterval("A power level strictly between 0 and 1."))
      .min(1)
      .optional()
      .describe("Target power levels for slope_for_power(). Default: [0.5, 0.8]."),
    reference_period: eventTime("Omitted event time. Default: the event-study handle's reference_period (-1, or -1 - anticipation for CS universal; -1 if the handle has none). A different value triggers a warning.").optional(),
    deltatrue: z
      .array(z.number())
      .min(1)
      .optional()
      .describe(
        "Optional hypothesized trend violation vector (one entry per event time, excluding the reference period). If provided, the tool additionally runs pretrends() and returns df_power.",
      ),
    target: z
      .enum(["overall_att", "post_average", "first_post"])
      .optional()
      .describe(
        "Target parameter for implied_bias, as in did_honest_sensitivity: overall_att by default when the event study records its event-time composition, else post_average.",
      ),
    seed: RNG_SEED.describe(
      "Optional RNG seed for the randomized integrals pretrends uses to compute power (mvtnorm::pmvnorm). Default 20260101, so reruns agree; the seed used is returned as seed_used.",
    ),
  }),
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    requireHandle(ctx.store, input.event_study_id, ["event_study"], "event_study");
    return runRTool(ctx, "power_analysis", {
      event_study_id: input.event_study_id,
      handle_id: reserveHandleId(ctx.store, "power_result"),
      ...definedFields(input, ["target_powers", "reference_period", "deltatrue", "target", "seed"]),
    });
  },
});
