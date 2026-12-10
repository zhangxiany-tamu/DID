// ============================================================================
// did-mcp — did_extract_event_study tool
// ============================================================================
// Given an `estimate` handle (MP / fixest / did_imputation / staggered_combined),
// returns a canonical {betahat, sigma, tVec} that downstream Step 4-5 tools
// (HonestDiD, pretrends) consume directly. Creates an `event_study` handle.

import { z } from "zod";
import { reserveHandleId } from "../engine/session.js";
import { definedFields, requireHandle, runRTool } from "./common.js";
import { ADDITIVE, defineTool } from "./registry.js";
import { eventTime, handleId } from "./schemas.js";

export const didExtractEventStudyTool = defineTool({
  name: "did_extract_event_study",
  description:
    "Step 3: given an `estimate` handle (MP / fixest / did_imputation / staggered_combined), return canonical {betahat, sigma, tVec} and register an `event_study` handle for downstream HonestDiD / pretrends tools.",
  inputSchema: z.strictObject({
    estimate_id: handleId("Handle id of an estimate (e.g. 'estimate_1') from did_estimate."),
    min_e: eventTime("Optional lower event-time bound to keep in the extracted event study.").optional(),
    max_e: eventTime("Optional upper event-time bound to keep in the extracted event study.").optional(),
  }),
  annotations: ADDITIVE,
  handler: async (input, ctx) => {
    requireHandle(ctx.store, input.estimate_id, ["estimate"], "estimate");
    return runRTool(ctx, "extract_event_study", {
      estimate_id: input.estimate_id,
      handle_id: reserveHandleId(ctx.store, "event_study"),
      ...definedFields(input, ["min_e", "max_e"]),
    });
  },
});
