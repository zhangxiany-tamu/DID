// ============================================================================
// did-mcp — Write a replay bundle to disk
// ============================================================================
// Validates everything first (target folder rules, input files), then writes:
// analysis.R, R/, calls.json, inputs.json, environment.json, expected/,
// README.md, replay.json and, with include_data, data/. Nothing outside the
// target folder is touched. An overwrite needs a did-mcp replay.json and
// removes only the files an export or a replay run writes: the top-level
// files, the step files in expected/ and results/, and the R sources the
// marker lists. Anything else (data/, outputs/, the user's own files) stays.

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { ToolInputError } from "../tools/common.js";
import type { RecordedCall } from "../types.js";
import { renderAnalysisScript } from "./analysisScript.js";
import {
  REPLAY_MARKER_FILE,
  type ReplayEnvironment,
  type ReplayMarker,
} from "./environment.js";
import { renderReadme } from "./readme.js";
import { renderSpecifications, specificationRows } from "./specifications.js";
import {
  type InputManifestEntry,
  type ReplayStep,
  buildInputManifest,
  buildReplaySteps,
  inputSources,
  scrubPaths,
  stepFileName,
} from "./spec.js";

/** R sources that are not part of the analysis runtime. */
const EXCLUDED_R_FILES: ReadonlySet<string> = new Set(["install_packages.R"]);
/** Top-level files every export writes; an overwrite replaces them. */
const GENERATED_FILES: readonly string[] = [
  "analysis.R", "calls.json", "inputs.json", "environment.json", "README.md", "specifications.md", REPLAY_MARKER_FILE,
];
/** Folders of per-step JSON files (expected/ from the export, results/ from a replay run). */
const STEP_FOLDERS: readonly string[] = ["expected", "results"];
/** A step file name, as stepFileName writes it. */
const STEP_FILE = /^step_\d{3,}_[a-z_]+\.json$/;
/** An R source name: a plain file name, so a marker cannot point outside R/. */
const R_FILE = /^[\w.-]+\.R$/;

export type ExportRequest = {
  readonly dir: string;
  readonly includeData: boolean;
  readonly overwrite: boolean;
};

export type ExportContext = {
  readonly calls: readonly RecordedCall[];
  /** The did-mcp r/ folder whose sources the bridge loads. */
  readonly rDir: string;
  readonly environment: ReplayEnvironment;
  /** Local folders (home, temp, output) removed from paths in recorded results. */
  readonly localFolders: readonly string[];
};

export type ExportOutcome = {
  readonly dir: string;
  readonly steps: number;
  readonly files: readonly string[];
  readonly inputs: readonly InputManifestEntry[];
};

/** The did-mcp marker in `dir`, or undefined when there is none or it belongs to something else. */
function readMarker(dir: string): ReplayMarker | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, REPLAY_MARKER_FILE), "utf-8"));
    const isReplay = typeof parsed === "object" && parsed !== null && (parsed as { kind?: unknown }).kind === "did-mcp-replay";
    return isReplay ? (parsed as ReplayMarker) : undefined;
  } catch {
    return undefined;
  }
}

/** Throws unless `dir` can be written; returns the marker of the previous replay it replaces. */
function checkTarget(dir: string, overwrite: boolean): ReplayMarker | undefined {
  if (!existsSync(dir)) return undefined;
  if (!statSync(dir).isDirectory()) throw new ToolInputError(`'${dir}' exists and is not a folder.`);
  if (readdirSync(dir).length === 0) return undefined;
  if (!overwrite) {
    throw new ToolInputError(
      `'${dir}' is not empty. Pass overwrite: true to replace a previous replay there, or choose another dir.`,
    );
  }
  const marker = readMarker(dir);
  if (!marker) {
    throw new ToolInputError(
      `'${dir}' is not empty and has no did-mcp ${REPLAY_MARKER_FILE}, so it is not a previous replay; refusing to overwrite it.`,
    );
  }
  return marker;
}

function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Throws unless every input file is still there and unchanged since it was loaded. */
function checkInputsForCopy(inputs: readonly InputManifestEntry[], sources: ReadonlyMap<string, string>): void {
  for (const input of inputs) {
    const source = sources.get(input.file);
    if (!source || !existsSync(source)) {
      throw new ToolInputError(`include_data: input file '${input.file}' no longer exists where it was loaded from.`);
    }
    if (sha256Of(source) !== input.sha256) {
      throw new ToolInputError(
        `include_data: '${input.file}' changed after it was loaded; copying it would not reproduce the analysis.`,
      );
    }
  }
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function isFolder(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

function removeFolderIfEmpty(path: string): void {
  if (isFolder(path) && readdirSync(path).length === 0) rmSync(path, { recursive: true });
}

/** Removes what the previous export (and any replay run of it) wrote, and nothing else. */
function clearPreviousReplay(dir: string, previous: ReplayMarker, rNames: readonly string[]): void {
  for (const name of GENERATED_FILES) {
    const path = join(dir, name);
    if (existsSync(path) && !isFolder(path)) rmSync(path);
  }
  for (const folder of STEP_FOLDERS.map((name) => join(dir, name)).filter(isFolder)) {
    for (const name of readdirSync(folder).filter((entry) => STEP_FILE.test(entry))) rmSync(join(folder, name));
    removeFolderIfEmpty(folder);
  }
  const recorded = Array.isArray(previous.r_files) ? previous.r_files.map((file) => String(file).replace(/^R\//, "")) : [];
  for (const name of new Set([...recorded, ...rNames].filter((entry) => R_FILE.test(entry)))) {
    rmSync(join(dir, "R", name), { force: true });
  }
  removeFolderIfEmpty(join(dir, "R"));
}

function rSourceNames(rDir: string): readonly string[] {
  return readdirSync(rDir).filter((name) => name.endsWith(".R") && !EXCLUDED_R_FILES.has(name)).sort();
}

function copyRSources(rDir: string, dir: string, names: readonly string[]): readonly string[] {
  mkdirSync(join(dir, "R"), { recursive: true });
  for (const name of names) copyFileSync(join(rDir, name), join(dir, "R", name));
  return names.map((name) => `R/${name}`);
}

/** Folders removed from paths in recorded results: local ones and those of the input files. */
function scrubFolders(calls: readonly RecordedCall[], localFolders: readonly string[]): readonly string[] {
  return [...localFolders, ...calls.flatMap((call) => call.inputs.map((input) => dirname(input.path)))];
}

function writeExpected(
  dir: string,
  calls: readonly RecordedCall[],
  localFolders: readonly string[],
): readonly string[] {
  const folders = scrubFolders(calls, localFolders);
  mkdirSync(join(dir, "expected"), { recursive: true });
  return calls.map((call) => {
    const name = `expected/${stepFileName(call)}`;
    writeJson(join(dir, name), scrubPaths(call.result ?? null, folders));
    return name;
  });
}

/** specifications.md: every specification the session estimated, read from path-scrubbed results. */
function writeSpecificationLog(
  dir: string,
  calls: readonly RecordedCall[],
  localFolders: readonly string[],
): readonly string[] {
  const folders = scrubFolders(calls, localFolders);
  const scrubbed = calls.map((call) => ({ ...call, result: scrubPaths(call.result ?? null, folders) }));
  writeFileSync(join(dir, "specifications.md"), renderSpecifications(specificationRows(scrubbed)));
  return ["specifications.md"];
}

function copyData(dir: string, inputs: readonly InputManifestEntry[], sources: ReadonlyMap<string, string>): readonly string[] {
  mkdirSync(join(dir, "data"), { recursive: true });
  return inputs.map((input) => {
    copyFileSync(sources.get(input.file) as string, join(dir, "data", input.file));
    return `data/${input.file}`;
  });
}

function writeSpecFiles(
  dir: string,
  steps: readonly ReplayStep[],
  inputs: readonly InputManifestEntry[],
  context: ExportContext,
  options: { readonly includeData: boolean; readonly rFiles: readonly string[] },
): readonly string[] {
  const { includeData, rFiles } = options;
  const version = context.environment.did_mcp_version;
  const marker: ReplayMarker = {
    kind: "did-mcp-replay", did_mcp_version: version, steps: steps.length, include_data: includeData, inputs, r_files: rFiles,
  };
  writeFileSync(join(dir, "analysis.R"), renderAnalysisScript(steps));
  writeJson(join(dir, "calls.json"), steps);
  writeJson(join(dir, "inputs.json"), inputs);
  writeJson(join(dir, "environment.json"), context.environment);
  writeFileSync(join(dir, "README.md"), renderReadme(steps, inputs, includeData, version));
  writeJson(join(dir, REPLAY_MARKER_FILE), marker);
  return ["analysis.R", "calls.json", "inputs.json", "environment.json", "README.md", REPLAY_MARKER_FILE];
}

export function exportReplay(request: ExportRequest, context: ExportContext): ExportOutcome {
  const { dir, includeData, overwrite } = request;
  if (context.calls.length === 0) {
    throw new ToolInputError("Nothing to export: no replayable R calls have succeeded in this session yet.");
  }
  const steps = buildReplaySteps(context.calls);
  const inputs = buildInputManifest(context.calls);
  const sources = inputSources(context.calls);
  const previous = checkTarget(dir, overwrite);
  if (includeData) checkInputsForCopy(inputs, sources);

  const rNames = rSourceNames(context.rDir);
  mkdirSync(dir, { recursive: true });
  if (previous) clearPreviousReplay(dir, previous, rNames);
  const rFiles = copyRSources(context.rDir, dir, rNames);
  const files = [
    ...writeSpecFiles(dir, steps, inputs, context, { includeData, rFiles }),
    ...writeSpecificationLog(dir, context.calls, context.localFolders),
    ...rFiles,
    ...writeExpected(dir, context.calls, context.localFolders),
    ...(includeData ? copyData(dir, inputs, sources) : []),
  ].sort();
  return { dir, steps: steps.length, files, inputs };
}
