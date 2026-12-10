// ============================================================================
// did-mcp — Shared tool helpers
// ============================================================================
// Handle lookups, panel-schema checks and the common "call R, wrap result"
// flow. Lookup helpers throw ToolInputError; the registry turns it into an
// error envelope. Handle registration happens in the worker pool.

import { getHandle, type SessionStore } from "../engine/session.js";
import type { RCaller } from "../engine/workerPool.js";
import {
  type DidToolResult,
  type HandleType,
  type ObjectHandle,
  type RpcError,
  type RpcMethod,
  errorResult,
  successResult,
} from "../types.js";

/** A problem with the caller's input; reported without a "failed:" prefix. */
export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

export type ToolContext = {
  readonly toolName: string;
  readonly timeoutMs: number;
  readonly store: SessionStore;
  readonly pool: RCaller;
};

export type PanelSchema = {
  readonly id_var: string;
  readonly time_var: string;
  readonly treat_timing_var: string;
  readonly treat_var?: string;
  readonly outcome_var?: string;
};

export function requireHandle(
  store: SessionStore,
  id: string,
  expected: readonly HandleType[],
  label: string,
): ObjectHandle {
  const handle = getHandle(store, id);
  if (!handle) throw new ToolInputError(`${label} handle '${id}' not found`);
  if (!expected.includes(handle.type)) {
    throw new ToolInputError(`handle '${id}' has type ${handle.type}, expected ${expected.join(" or ")}`);
  }
  return handle;
}

/** The column schema of a panel handle; errors if the handle lacks one. */
export function requirePanel(store: SessionStore, panelId: string): PanelSchema {
  const schema = requireHandle(store, panelId, ["panel"], "panel").schema ?? {};
  const { id_var, time_var, treat_timing_var } = schema;
  if (!id_var || !time_var || !treat_timing_var) {
    throw new ToolInputError(
      `panel '${panelId}' is missing column schema (id_var/time_var/treat_timing_var). Re-load with did_load_panel.`,
    );
  }
  return { ...schema, id_var, time_var, treat_timing_var };
}

/** Explicit outcome, else the panel's; errors when neither is set. */
export function requireOutcome(
  toolName: string,
  explicit: string | undefined,
  schema: PanelSchema,
): string {
  const outcome = explicit ?? schema.outcome_var ?? "";
  if (!outcome) {
    throw new ToolInputError(
      `${toolName}: outcome_var is required (pass it, or re-load the panel with outcome_var set).`,
    );
  }
  return outcome;
}

/** Panel column names in the shape the R handlers expect. */
export function panelColumns(schema: PanelSchema): Record<string, string> {
  return {
    id_var: schema.id_var,
    time_var: schema.time_var,
    treat_timing_var: schema.treat_timing_var,
    treat_var: schema.treat_var ?? "",
  };
}

/** The entries of `input` named in `keys` whose value is not undefined. */
export function definedFields<T extends object>(
  input: T,
  keys: readonly (keyof T & string)[],
): Record<string, unknown> {
  return Object.fromEntries(
    keys.filter((key) => input[key] !== undefined).map((key) => [key, input[key]]),
  );
}

export function rErrorResult(error: RpcError): DidToolResult {
  return errorResult(error.message, {
    code: error.code,
    suggestion: error.suggestion,
    traceback: error.traceback,
  });
}

/** Calls R with the tool's time budget; created handles are registered by the pool. */
export async function runRTool(
  ctx: ToolContext,
  method: RpcMethod,
  params: Record<string, unknown>,
): Promise<DidToolResult> {
  const response = await ctx.pool.call(method, params, {
    timeoutMs: ctx.timeoutMs,
    createdBy: ctx.toolName,
  });
  if (response.error) return rErrorResult(response.error);
  return successResult({
    ...(response.result as object),
    warnings: response.warnings ?? [],
    stdout: response.stdout ?? [],
  });
}
