// ============================================================================
// did-mcp — Tool list (order = tools/list order)
// ============================================================================
// Tool names are a public contract: skill/SKILL.md, skill/METHOD_MATRIX.md,
// the workflow and the validation scripts call them by name.

import type { ToolDefinition } from "./registry.js";
import { didPingTool } from "./didPing.js";
import { didSessionTool } from "./didSession.js";
import { didLoadPanelTool } from "./didLoadPanel.js";
import { didCheckPanelTool } from "./didCheckPanel.js";
import { didProfileDesignTool } from "./didProfileDesign.js";
import { didRecodeNeverTreatedTool } from "./didRecodeNeverTreated.js";
import { didPlotRolloutTool } from "./didPlotRollout.js";
import { didEstimateTool } from "./didEstimate.js";
import { didCompareEstimatorsTool } from "./didCompareEstimators.js";
import { didRobustnessTool } from "./didRobustness.js";
import { didExtractEventStudyTool } from "./didExtractEventStudy.js";
import { didHonestSensitivityTool } from "./didHonestSensitivity.js";
import { didPowerAnalysisTool } from "./didPowerAnalysis.js";
import { didDiagnoseTwfeTool } from "./didDiagnoseTwfe.js";
import { didPlotTool } from "./didPlot.js";
import { didDrdidTool } from "./didDrdid.js";
import { didReportTool } from "./didReport.js";
import { didExportReplayTool } from "./didExportReplay.js";

export const DID_TOOLS: readonly ToolDefinition[] = [
  didPingTool,
  didSessionTool,
  didLoadPanelTool,
  didCheckPanelTool,
  didProfileDesignTool,
  didRecodeNeverTreatedTool,
  didPlotRolloutTool,
  didEstimateTool,
  didCompareEstimatorsTool,
  didRobustnessTool,
  didExtractEventStudyTool,
  didHonestSensitivityTool,
  didPowerAnalysisTool,
  didDiagnoseTwfeTool,
  didPlotTool,
  didDrdidTool,
  didReportTool,
  didExportReplayTool,
];
