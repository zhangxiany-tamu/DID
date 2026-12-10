// ============================================================================
// did-mcp — did_honest_sensitivity tool
// ============================================================================
// Takes an `event_study` handle (from did_extract_event_study) and runs
// HonestDiD relative-magnitudes (default) or smoothness sensitivity plus
// constructOriginalCS, all for one target parameter (l_vec). Returns an
// `honest_result` handle and a payload with robust CIs per M, the original
// CI and the breakdown M.

import { z } from "zod";
import { LONG_TOOL_TIMEOUT_MS } from "../config.js";
import { reserveHandleId } from "../engine/session.js";
import { definedFields, requireHandle, runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import { EVENT_STUDY_ID, eventTime } from "./schemas.js";

const FORWARDED_OPTIONS = [
  "method",
  "Mbarvec",
  "Mvec",
  "smoothness_method",
  "reference_period",
  "max_pre_periods",
  "max_post_periods",
  "target",
  "l_vec",
  "refine_breakdown",
] as const;

const mGrid = (description: string) => z.array(z.number().nonnegative()).min(1).describe(description);

export const didHonestSensitivityTool = defineTool({
  name: "did_honest_sensitivity",
  description:
    "Step 5: HonestDiD robust sensitivity analysis. Takes an `event_study` handle; returns robust confidence intervals under relative-magnitude (default) or smoothness restrictions on pre-trend violations, plus the original (non-robust) CI, for one target parameter. By default the target is the overall ATT, the post-period effects weighted by the treated units observed at each event time (the average over treated unit-periods that the estimators' overall ATTs report); event studies without a recorded event-time composition default to the equally weighted post-period average. target='post_average', 'first_post' or a custom l_vec are also available; the result names the target in target/target_label and gives its point estimate as target_estimate. When an event window leaves out post event times the estimate observes (max_post_periods here, or max_e given earlier), the label says 'overall ATT over the window only' and `notes` names them. breakdown_M is the largest tested M whose robust CI excludes zero; it is 0 when the original CI already includes zero (significant_original=false), and breakdown_censored=true means every tested M excluded zero, so the true breakdown is at least breakdown_M. Registers an `honest_result` handle.",
  inputSchema: z.strictObject({
    event_study_id: EVENT_STUDY_ID,
    method: z
      .enum(["relative_magnitudes", "smoothness"])
      .optional()
      .describe(
        "relative_magnitudes (default): bound post-trend violations by Mbar x max pre-trend violation. smoothness: bound second differences of the trend by M.",
      ),
    Mbarvec: mGrid(
      "Mbar values for method='relative_magnitudes'. Default: 0, 0.5, 1, 1.5, 2.",
    ).optional(),
    Mvec: mGrid(
      "M values for method='smoothness' (outcome units). Default: HonestDiD's data-driven grid.",
    ).optional(),
    smoothness_method: z
      .enum(["FLCI", "Conditional", "C-F", "C-LF"])
      .optional()
      .describe("Inference method for smoothness. Default: 'FLCI' (fixed-length CIs)."),
    reference_period: eventTime(
      "Omitted event time in the event study. Default: the event-study handle's reference_period (-1 if the handle has none); a different value triggers a warning. Pre = tVec < reference, post = tVec > reference; if tVec contains this value it is dropped. Anticipation periods (reference < e < 0) stay in the post block with weight 0 in the target.",
    ).optional(),
    max_pre_periods: z
      .int()
      .positive()
      .optional()
      .describe(
        "Max number of pre-treatment periods to keep (closest-to-zero retained). Default 5. Pass a large value to disable. HonestDiD scales poorly with n_pre; 10-pre is about 70 s per Mbar.",
      ),
    max_post_periods: z
      .int()
      .positive()
      .optional()
      .describe("Max number of post-treatment periods to keep (earliest retained). Default 5. Pass a large value to disable."),
    target: z
      .enum(["overall_att", "post_average", "first_post"])
      .optional()
      .describe(
        "Target parameter for the original CI, robust CIs and breakdown: overall_att (the default when the event study records its event-time composition: post-period effects weighted by treated units, matching the overall ATT), post_average (equal weights on the kept post periods; the default otherwise) or first_post (the first post-period effect, HonestDiD's own default). Anticipation periods get weight 0. Ignored when l_vec is given.",
      ),
    l_vec: z
      .array(z.number())
      .min(1)
      .optional()
      .describe(
        "Custom weights over the kept post-treatment periods (one per period, earliest first). Overrides target.",
      ),
    refine_breakdown: z
      .boolean()
      .default(true)
      .describe(
        "Bisect between the last tested M whose CI excludes zero and the first that covers it, to sharpen breakdown_M. Default true.",
      ),
  }),
  timeoutMs: LONG_TOOL_TIMEOUT_MS,
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    requireHandle(ctx.store, input.event_study_id, ["event_study"], "event_study");
    return runRTool(ctx, "honest_sensitivity", {
      event_study_id: input.event_study_id,
      handle_id: reserveHandleId(ctx.store, "honest_result"),
      ...definedFields(input, FORWARDED_OPTIONS),
    });
  },
});
