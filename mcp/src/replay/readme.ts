// ============================================================================
// did-mcp — README.md of a replay bundle
// ============================================================================

import type { InputManifestEntry, ReplayStep } from "./spec.js";

function inputLines(inputs: readonly InputManifestEntry[], includeData: boolean): string {
  if (inputs.length === 0) return "This analysis read no input files.";
  const files = inputs.map((input) => `- \`${input.file}\` (${input.size_bytes} bytes, SHA-256 \`${input.sha256}\`)`).join("\n");
  const where = includeData
    ? "Copies are in `data/`."
    : "The data are **not included**: put these files in `data/` next to `analysis.R`, or point `DID_REPLAY_DATA_DIR` at the folder that holds them. Their checksums are verified before anything runs.";
  return `${where}\n\n${files}`;
}

function stepLines(steps: readonly ReplayStep[]): string {
  return steps.map((step) => `${step.seq}. \`${step.tool}\` (${step.method})`).join("\n");
}

export function renderReadme(
  steps: readonly ReplayStep[],
  inputs: readonly InputManifestEntry[],
  includeData: boolean,
  didMcpVersion: string,
): string {
  return `# Replay of a did-mcp analysis

Rerun the analysis with only R and the R packages it used: no agent, no Node, no MCP
server. Created by \`did_export_replay\` (did-mcp ${didMcpVersion}).

## Rerun

\`\`\`bash
cd <this folder>
Rscript analysis.R
\`\`\`

Do not use \`--vanilla\`, so your user library or renv project applies; or set \`R_LIBS\`.
The script sources the bundled R code, checks the input checksums, warns when an installed
package version differs from \`environment.json\`, runs the ${steps.length} steps below, writes
each result to \`results/\`, and compares it with \`expected/\`: numbers at a relative
tolerance of 1e-8, text exactly once local paths in it are reduced to their last part and
date-times (when a step ran) are masked. Fields holding file paths, timings or package
provenance are skipped. It prints
\`REPLAY MATCH\` or \`REPLAY MISMATCH\` and exits with status 1 on a mismatch.

Environment variables: \`DID_REPLAY_DATA_DIR\` (input folder, default \`data/\`) and
\`DID_REPLAY_IGNORE_CHECKSUMS=1\` (skip the input checks).

## Data

${inputLines(inputs, includeData)}

## Steps

${stepLines(steps)}

## Files

| File | Content |
|---|---|
| \`analysis.R\` | One block per step; each calls the did-mcp R handler with the recorded parameters |
| \`R/\` | The did-mcp R sources (\`bridge.R\`, handlers, \`replay_runner.R\`) |
| \`calls.json\` | The recorded steps: tool, method, parameters, handles created |
| \`specifications.md\` | Every specification the session estimated, with its overall ATT |
| \`inputs.json\` | Input file names, sizes and SHA-256 checksums |
| \`environment.json\` | R version, platform, did-mcp version and package versions |
| \`expected/\` | The original result of each step, for the comparison |
| \`results/\` | The result of each step in the latest rerun (written by \`analysis.R\`) |
| \`outputs/\` | Plots and reports the rerun writes |
| \`replay.json\` | Marker used by \`did_export_replay\` to recognise this folder |
${includeData ? "| `data/` | Copies of the input files |\n" : ""}
Bootstrap seeds are part of the recorded parameters, so random steps give the same numbers.
Absolute local paths are not stored anywhere in this folder.
`;
}
