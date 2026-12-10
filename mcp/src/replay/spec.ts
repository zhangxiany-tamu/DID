// ============================================================================
// did-mcp — Replay spec: turn the call log into a portable, path-free spec
// ============================================================================
// Pure functions. Absolute local paths never leave this module: input files
// are renamed to their base names (they live in data/ next to analysis.R) and
// local paths in recorded results are reduced to their last part.

import { basename } from "node:path";
import type { RecordedCall, RpcMethod } from "../types.js";
import { ToolInputError } from "../tools/common.js";

/** Methods that draw random numbers (bootstrap, randomized integrals): their seed must be explicit. */
const SEEDED_METHODS: readonly RpcMethod[] = ["estimate", "compare_estimators", "robustness", "power_analysis", "drdid"];

export type ReplayStep = {
  readonly seq: number;
  readonly tool: string;
  readonly method: RpcMethod;
  readonly handles_created: readonly string[];
  /** Params for R; input paths are base names, resolved against data/ by analysis.R. */
  readonly params: Readonly<Record<string, unknown>>;
  /** Names of params in `params` that hold input file names. */
  readonly input_params: readonly string[];
  /** Set when the call carried no seed and the one R used was added to `params`. */
  readonly seed_made_explicit?: number;
};

export type InputManifestEntry = {
  readonly file: string;
  readonly size_bytes: number;
  readonly sha256: string;
};

type JsonObject = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** First numeric `seed_used` found anywhere in an R result (estimate or compare). */
export function findSeedUsed(value: unknown): number | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findSeedUsed(item);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isObject(value)) return undefined;
  if (typeof value.seed_used === "number") return value.seed_used;
  for (const item of Object.values(value)) {
    const found = findSeedUsed(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

// Local paths in recorded text are reduced to their last part, by the same
// rule as replay_scrub_text in r/replay_runner.R, which cleans the replayed
// results before they are compared with expected/ (scrub-cases.json tests
// both). A path starts with "/" (followed by a name), "~/", "C:\" or "\\",
// not glued to a word, a URL or another path; a known local folder, whose name
// may hold spaces, also starts one. It runs to the end of its word, and on
// across a space while the text so far has no file extension and the next
// word holds a separator ("/Volumes/Data Drive/x.csv"). Words split at ASCII
// whitespace only, as in R's PCRE (JavaScript's \s also matches U+00A0, U+2028
// and other Unicode spaces).
const PATH_START = /(?<![\w.:~\\/])(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/(?=[\w.~@+-]))/;
const GLUED = /[\w.:~\\/]/;
const TRAILING_PUNCTUATION = /[)\]}>,;:'"!?]+$/;
const FILE_EXTENSION = /\.[A-Za-z0-9]{1,6}$/;

type PathStart = { readonly start: number; readonly minEnd: number };

/** First occurrence of `folder` in `text` that is not glued to the text before it, or -1. */
function folderStart(text: string, folder: string, from = 0): number {
  const at = text.indexOf(folder, from);
  if (at <= 0) return at;
  return GLUED.test(text[at - 1] ?? "") ? folderStart(text, folder, at + 1) : at;
}

/** The first path start in `text`; at a known folder the path covers at least the folder. */
function nextPathStart(text: string, folders: readonly string[]): PathStart | undefined {
  const match = PATH_START.exec(text);
  const byRule: PathStart | undefined = match ? { start: match.index, minEnd: match.index } : undefined;
  return folders.reduce<PathStart | undefined>((best, folder) => {
    const start = folderStart(text, folder);
    if (start < 0) return best;
    const candidate = { start, minEnd: start + folder.length };
    const earlier = !best || start < best.start || (start === best.start && candidate.minEnd > best.minEnd);
    return earlier ? candidate : best;
  }, byRule);
}

function wordEnd(text: string, from: number): number {
  return from + (/^[^\t\n\v\f\r ]*/.exec(text.slice(from))?.[0].length ?? 0);
}

function pathEnd(text: string, start: number, minEnd: number): number {
  const end = wordEnd(text, minEnd);
  const words = text.slice(start, end).split(/[\t\n\v\f\r ]+/);
  const last = (words[words.length - 1] ?? "").replace(TRAILING_PUNCTUATION, "");
  if (FILE_EXTENSION.test(last)) return end;
  const next = /^ ([^\t\n\v\f\r ]+)/.exec(text.slice(end));
  return next && /[\\/]/.test(next[1] ?? "") ? pathEnd(text, start, end + 1) : end;
}

function scrubText(text: string, folders: readonly string[]): string {
  const hit = nextPathStart(text, folders);
  if (!hit) return text;
  const end = pathEnd(text, hit.start, hit.minEnd);
  const region = text.slice(hit.start, end);
  const base = region.slice(Math.max(region.lastIndexOf("/"), region.lastIndexOf("\\")) + 1);
  return text.slice(0, hit.start) + base + scrubText(text.slice(end), folders);
}

/**
 * Copy of `value` with every local path in its strings reduced to its last
 * part. `localFolders` (the home, temp and output folders, the input folders)
 * are recognised whole, even with spaces in their names.
 */
export function scrubPaths(value: unknown, localFolders: readonly string[] = []): unknown {
  const folders = [...new Set(localFolders.map((folder) => folder.replace(/[\\/]+$/, "")))]
    .filter((folder) => folder.length > 1)
    .sort((a, b) => b.length - a.length);
  const walk = (item: unknown): unknown => {
    if (typeof item === "string") return scrubText(item, folders);
    if (Array.isArray(item)) return item.map(walk);
    if (isObject(item)) return Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, walk(inner)]));
    return item;
  };
  return walk(value);
}

function portableName(path: string): string {
  return basename(path.replace(/\\/g, "/"));
}

function withBaseNames(call: RecordedCall): { params: JsonObject; inputParams: string[] } {
  const entries = call.inputs.map((input) => [input.param, portableName(input.path)] as const);
  return {
    params: { ...call.params, ...Object.fromEntries(entries) },
    inputParams: entries.map(([param]) => param),
  };
}

function withExplicitSeed(call: RecordedCall, params: JsonObject): { params: JsonObject; seed?: number } {
  if (!SEEDED_METHODS.includes(call.method) || params.seed !== undefined) return { params };
  const seed = findSeedUsed(call.result);
  return seed === undefined ? { params } : { params: { ...params, seed }, seed };
}

function toStep(call: RecordedCall): ReplayStep {
  if (call.inputError) {
    throw new ToolInputError(
      `step ${call.seq} (${call.tool}): an input file could not be read when the call was made ` +
        `(${call.inputError}), so its checksum is unknown and the replay cannot be verified.`,
    );
  }
  const named = withBaseNames(call);
  const seeded = withExplicitSeed(call, named.params);
  return {
    seq: call.seq,
    tool: call.tool,
    method: call.method,
    handles_created: call.handlesCreated,
    params: seeded.params,
    input_params: named.inputParams,
    ...(seeded.seed === undefined ? {} : { seed_made_explicit: seeded.seed }),
  };
}

/** One portable step per recorded call; throws ToolInputError when a step cannot be replayed. */
export function buildReplaySteps(calls: readonly RecordedCall[]): readonly ReplayStep[] {
  return calls.map(toStep);
}

/** Unique input files by base name; two different files with one name are an error. */
export function buildInputManifest(calls: readonly RecordedCall[]): readonly InputManifestEntry[] {
  const byName = new Map<string, InputManifestEntry>();
  for (const input of calls.flatMap((call) => call.inputs)) {
    const file = portableName(input.path);
    const entry: InputManifestEntry = { file, size_bytes: input.sizeBytes, sha256: input.sha256 };
    const known = byName.get(file);
    if (known && known.sha256 !== entry.sha256) {
      throw new ToolInputError(
        `two different input files are both named '${file}'; rename one and reload it so the replay can keep them apart.`,
      );
    }
    byName.set(file, entry);
  }
  return [...byName.values()];
}

/** Absolute source path of each input file by base name (for include_data). */
export function inputSources(calls: readonly RecordedCall[]): ReadonlyMap<string, string> {
  return new Map(calls.flatMap((call) => call.inputs).map((input) => [portableName(input.path), input.path]));
}

/** File name stem shared by results/ and expected/: step_003_estimate.json. */
export function stepFileName(step: Pick<ReplayStep, "seq" | "method">): string {
  return `step_${String(step.seq).padStart(3, "0")}_${step.method}.json`;
}
