// ============================================================================
// did-mcp — Core Type Definitions
// ============================================================================

import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

// ----------------------------------------------------------------------------
// Object Handle System
// ----------------------------------------------------------------------------
// Handles are the data contract between tool calls. Each tool returns a typed
// handle; later tools accept that handle as input. The R object lives in the
// worker process (and, written through, in the session directory); the
// handle is a stable string ID.

export type HandleType =
  | "panel"           // loaded panel data (data.frame)
  | "design_profile"  // output of did_profile_design
  | "estimate"        // did_estimate / did_compare_estimators / did_drdid result
  | "event_study"     // canonical { betahat, sigma, tVec } from did_extract_event_study
  | "plot"            // file-on-disk PNG
  | "twfe_diagnostic" // did_diagnose_twfe result
  | "power_result"    // did_power_analysis result
  | "honest_result"   // did_honest_sensitivity result
  | "report";         // did_report markdown file

export type PersistenceClass =
  | "serializable"    // snapshot on disk; restored after a worker restart
  | "ephemeral";      // lost when its worker exits

/** R classes known to survive saveRDS/readRDS cleanly for DID workflows. */
export const SERIALIZABLE_R_CLASSES: ReadonlySet<string> = new Set([
  "data.frame",
  "tbl_df",
  "data.table",
  "list",
  "numeric",
  "integer",
  "character",
  "logical",
  "factor",
  "matrix",
  "array",
  // DID-specific:
  "MP",              // did::att_gt() return
  "AGGTEobj",        // did::aggte() return
  "fixest",          // fixest::feols() return
  "fixest_multi",    // fixest multi-lhs/rhs return
  "did_imputation",         // didimputation return (legacy)
  "did_imputation_result",  // tagged didimputation return
  "staggered",              // staggered package return
  "staggered_combined",     // wrapped staggered return (simple + eventstudy)
  "drdid",                  // DRDID return
  "honest_did",             // HonestDiD return (legacy)
  "honest_did_result",      // tagged sensitivity result
  "pretrends",              // pretrends return
  "power_result",           // tagged power analysis result
  "twfe_diagnostic_result", // tagged TWFE diagnostic result
  "report",                 // tagged narrative report
  "plot_file",              // plot handle: file path on disk
]);

/**
 * A handle survives a worker restart only when its class is known to
 * round-trip through saveRDS AND the R side reports that its write-through
 * snapshot succeeded.
 */
export function getPersistenceClass(rClass: string, persisted = true): PersistenceClass {
  return persisted && SERIALIZABLE_R_CLASSES.has(rClass) ? "serializable" : "ephemeral";
}

export type RuntimeType = "r";

export type ObjectHandle = {
  readonly id: string;
  readonly type: HandleType;
  readonly runtime: RuntimeType;
  readonly rClass: string;
  readonly persistenceClass: PersistenceClass;
  readonly sessionId: string;
  readonly workerId: string;
  readonly createdBy: string;
  readonly createdAt: number;
  readonly sizeBytes: number;
  readonly summary: string;
  readonly schema?: Readonly<Record<string, string>>;
};

// ----------------------------------------------------------------------------
// R Bridge Protocol (NDJSON over stdin/stdout)
// ----------------------------------------------------------------------------

export type RpcMethod =
  | "ping"
  | "restore"
  | "list_objects"
  | "drop_object"
  | "load_panel"
  | "check_panel"
  | "profile_design"
  | "plot_rollout"
  | "recode_never_treated"
  | "estimate"
  | "compare_estimators"
  | "robustness"
  | "extract_event_study"
  | "honest_sensitivity"
  | "power_analysis"
  | "diagnose_twfe"
  | "plot"
  | "drdid"
  | "report";

export type RpcRequest = {
  readonly id: number;
  readonly method: RpcMethod;
  readonly params: Record<string, unknown>;
};

export type RpcError = {
  readonly code: number;
  readonly message: string;
  readonly traceback?: string;
  readonly suggestion?: string;
};

export type RpcResponse = {
  readonly id: number;
  readonly result?: unknown;
  readonly error?: RpcError;
  readonly warnings?: readonly string[];
  readonly stdout?: readonly string[];
  readonly objectsCreated?: readonly RpcObjectCreated[];
  /** Created handles whose write-through snapshot failed (R side). */
  readonly persistFailed?: readonly string[];
};

export type RpcObjectCreated = {
  readonly id: string;
  readonly type: HandleType;
  readonly rClass: string;
  readonly summary: string;
  readonly sizeBytes: number;
  readonly schema?: Record<string, string>;
};

// ----------------------------------------------------------------------------
// Session State (immutable updates)
// ----------------------------------------------------------------------------

/** An input file read by an R call, hashed when the call was made. */
export type InputFile = {
  /** Name of the request parameter that carried the path (e.g. "path"). */
  readonly param: string;
  /** Absolute path as sent to R; kept in memory only, never exported. */
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
};

/** One successful R call made by a tool, kept for the replay export. */
export type RecordedCall = {
  /** 1-based position in the session. */
  readonly seq: number;
  /** Tool that made the call (e.g. "did_estimate"). */
  readonly tool: string;
  readonly method: RpcMethod;
  /** The params exactly as sent to R. */
  readonly params: Readonly<Record<string, unknown>>;
  readonly handlesCreated: readonly string[];
  /** R's `result`, as parsed from the response. */
  readonly result: unknown;
  readonly inputs: readonly InputFile[];
  /** Set when an input file could not be hashed; the export refuses such a step. */
  readonly inputError?: string;
};

export type SessionState = {
  readonly sessionId: string;
  readonly handles: ReadonlyMap<string, ObjectHandle>;
  readonly nextId: Readonly<Record<HandleType, number>>;
  /** Successful replayable R calls, in order. */
  readonly calls: readonly RecordedCall[];
};

export function createSessionState(sessionId: string): SessionState {
  return {
    sessionId,
    handles: new Map(),
    calls: [],
    nextId: {
      panel: 0,
      design_profile: 0,
      estimate: 0,
      event_study: 0,
      plot: 0,
      twfe_diagnostic: 0,
      power_result: 0,
      honest_result: 0,
      report: 0,
    },
  };
}

export function nextHandleId(
  state: SessionState,
  type: HandleType,
): { id: string; nextId: Readonly<Record<HandleType, number>> } {
  const counter = state.nextId[type] + 1;
  return {
    id: `${type}_${counter}`,
    nextId: { ...state.nextId, [type]: counter },
  };
}

// ----------------------------------------------------------------------------
// Tool Result Envelope
// ----------------------------------------------------------------------------
// content[0] is a text block holding a compact JSON string; isError marks
// failures. Scripts and the workflow parse this shape.

export type DidToolResult = {
  readonly content: ReadonlyArray<{ type: "text"; text: string }>;
  readonly isError?: boolean;
};

/** Results larger than this are written to disk and replaced by a pointer. */
export const LARGE_RESULT_CHARS = 100_000;
export const LARGE_RESULT_PREVIEW_CHARS = 2_000;
const CHARS_PER_KB = 1024;

function textResult(json: string, isError = false): DidToolResult {
  const content = [{ type: "text" as const, text: json }];
  return isError ? { content, isError } : { content };
}

function persistLargeResult(json: string): DidToolResult {
  const dir = join(tmpdir(), "did-mcp", "results");
  mkdirSync(dir, { recursive: true });
  const filepath = join(dir, `result_${randomBytes(6).toString("hex")}.json`);
  writeFileSync(filepath, json, "utf-8");
  const sizeKB = Number((json.length / CHARS_PER_KB).toFixed(1));
  return textResult(JSON.stringify({
    _persisted: true,
    message: `Result too large (${sizeKB}KB). Full output saved to: ${filepath}`,
    preview_text: `${json.slice(0, LARGE_RESULT_PREVIEW_CHARS)}\n... (truncated)`,
    original_size_kb: sizeKB,
    filepath,
  }));
}

export function successResult(data: unknown): DidToolResult {
  const json = JSON.stringify(data);
  if (json.length <= LARGE_RESULT_CHARS) return textResult(json);
  try {
    return persistLargeResult(json);
  } catch (error) {
    console.error(
      `[did-mcp] could not write large result to disk, returning it inline: ${(error as Error).message}`,
    );
    return textResult(json);
  }
}

export function errorResult(
  message: string,
  details?: Record<string, unknown>,
): DidToolResult {
  return textResult(JSON.stringify({ error: true, message, ...details }), true);
}

// ----------------------------------------------------------------------------
// Store (immutable state, replaced wholesale on every update)
// ----------------------------------------------------------------------------

export type Store<T> = {
  getState: () => T;
  setState: (updater: (prev: T) => T) => void;
};

export function createStore<T>(initialState: T): Store<T> {
  let state = initialState;
  return {
    getState: () => state,
    setState: (updater: (prev: T) => T) => {
      state = updater(state);
    },
  };
}
