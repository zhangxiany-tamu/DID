// ============================================================================
// did-mcp — did_export_replay tool
// ============================================================================
// Writes the session's successful R calls as a folder a coauthor or referee
// can rerun with only R: analysis.R, the did-mcp R sources, the recorded
// steps, input checksums, the environment and the original results. See
// src/replay/ and the "Replay export" section of mcp/README.md.

import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { defaultBridgeScript } from "../engine/bridgePath.js";
import { getRecordedCalls } from "../engine/session.js";
import { exportReplay } from "../replay/exportReplay.js";
import { buildEnvironment } from "../replay/environment.js";
import { readServerVersion } from "../version.js";
import { successResult } from "../types.js";
import { rErrorResult } from "./common.js";
import { defineTool } from "./registry.js";

const DEFAULT_REPLAY_FOLDER = "replay";

export const didExportReplayTool = defineTool({
  name: "did_export_replay",
  description:
    "Export the analysis so far as an agent-free replay: a folder with analysis.R (one block per successful R call, with its exact parameters and seeds), the did-mcp R sources, calls.json, inputs.json (file names, sizes, SHA-256), environment.json (R and package versions), expected/ (the original results) and a README. A coauthor or referee reruns it with `Rscript analysis.R` using only R and the R packages (no agent, Node or MCP) and gets a match/mismatch report against expected/ at 1e-8 relative tolerance. No absolute local paths are written. Data are copied only with include_data. Returns the folder, the number of steps and the files written.",
  inputSchema: z.strictObject({
    dir: z
      .string()
      .min(1)
      .refine((value) => isAbsolute(value), "dir must be an absolute path")
      .optional()
      .describe("Absolute path of a durable folder for the replay. Default: a `replay/` folder in the session output directory (temporary; give a durable dir to keep it)."),
    include_data: z
      .boolean()
      .default(false)
      .describe("Copy the input files into data/. Default false: only names, sizes and checksums are recorded, so data stay private."),
    overwrite: z
      .boolean()
      .default(false)
      .describe("Replace a previous replay in a non-empty dir. Refused unless the folder holds a replay.json from an earlier export. Default false."),
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: async (input, ctx) => {
    const ping = await ctx.pool.call("ping", {}, { timeoutMs: ctx.timeoutMs, createdBy: ctx.toolName });
    if (ping.error) return rErrorResult(ping.error);
    const { outputDir } = ctx.pool.getStatus();
    const outcome = exportReplay(
      {
        dir: input.dir ?? join(outputDir, DEFAULT_REPLAY_FOLDER),
        includeData: input.include_data,
        overwrite: input.overwrite,
      },
      {
        calls: getRecordedCalls(ctx.store),
        rDir: dirname(defaultBridgeScript()),
        environment: buildEnvironment(ping.result, readServerVersion()),
        localFolders: [outputDir, homedir(), tmpdir()],
      },
    );
    return successResult({
      dir: outcome.dir,
      steps: outcome.steps,
      files: outcome.files,
      include_data: input.include_data,
      inputs: outcome.inputs,
      rerun: "cd into dir, then: Rscript analysis.R",
      warnings: [],
      stdout: [],
    });
  },
});
