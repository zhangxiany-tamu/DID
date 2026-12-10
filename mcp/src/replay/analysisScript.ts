// ============================================================================
// did-mcp — analysis.R generator
// ============================================================================
// One block per recorded step. Each block hands the step's params, as a JSON
// literal, to the same dispatch() path the MCP server uses; replay_runner.R
// does the checks, the bookkeeping and the comparison with expected/.

import type { ReplayStep } from "./spec.js";

const SCRIPT_HEADER = `# Replay of a did-mcp analysis. Run from this folder with:
#   Rscript analysis.R
# (not --vanilla, so your library or renv applies; or set R_LIBS). It needs only
# R and the R packages the analysis used: no agent, no Node, no MCP server.
#
# Input files are read from data/ next to this script, or from the folder in
# DID_REPLAY_DATA_DIR. Their SHA-256 checksums are verified before anything
# runs (set DID_REPLAY_IGNORE_CHECKSUMS=1 to skip). Every step's result is
# written to results/ and compared with expected/ at the end.
`;

const SCRIPT_SETUP = `
replay_root <- local({
  file_arg <- sub("^--file=", "", grep("^--file=", commandArgs(trailingOnly = FALSE), value = TRUE))
  if (length(file_arg) > 0L) {
    dirname(normalizePath(gsub("~+~", " ", file_arg[1], fixed = TRUE), mustWork = TRUE))
  } else {
    getwd()
  }
})
Sys.setenv(
  DID_MCP_BRIDGE_DIR = file.path(replay_root, "R"),
  DID_MCP_OUTPUT_DIR = file.path(replay_root, "outputs")
)
source(file.path(replay_root, "R", "bridge.R"))
source(file.path(replay_root, "R", "replay_runner.R"))
replay <- replay_open(replay_root)
`;

/** JSON text that is safe inside an R source file: ASCII only. */
function asciiJson(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(
    /[\u007f-￿]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** An R raw string whose delimiter does not occur in `text`: r"---( ... )---". */
export function rawString(text: string): string {
  let dashes = "---";
  while (text.includes(`)${dashes}"`)) dashes += "-";
  return `r"${dashes}(${text})${dashes}"`;
}

function stepComment(step: ReplayStep, total: number): string {
  const created = step.handles_created.length > 0 ? ` -> ${step.handles_created.join(", ")}` : "";
  const lines = [`# ---- Step ${step.seq} of ${total}: ${step.tool} (RPC "${step.method}")${created}`];
  if (step.seed_made_explicit !== undefined) {
    lines.push(
      `# The original call carried no seed; R used ${step.seed_made_explicit}. It is written out below so the replay is exact.`,
    );
  }
  return lines.join("\n");
}

function inputParamsArg(step: ReplayStep): string {
  if (step.input_params.length === 0) return "";
  return `,\n  input_params = c(${step.input_params.map((name) => JSON.stringify(name)).join(", ")})`;
}

function stepBlock(step: ReplayStep, total: number): string {
  return (
    `${stepComment(step, total)}\n` +
    `replay_step(replay, ${step.seq}L, ${JSON.stringify(step.tool)}, ${JSON.stringify(step.method)},\n` +
    `  params_json = ${rawString(asciiJson(step.params))}${inputParamsArg(step)})\n`
  );
}

export function renderAnalysisScript(steps: readonly ReplayStep[]): string {
  const blocks = steps.map((step) => stepBlock(step, steps.length)).join("\n");
  return `${SCRIPT_HEADER}${SCRIPT_SETUP}\n${blocks}\nreplay_finish(replay)\n`;
}
