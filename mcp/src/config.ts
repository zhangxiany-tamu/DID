// ============================================================================
// did-mcp — Runtime configuration from the environment
// ============================================================================
// Tool time budgets, worker recycling and the R executable. Every variable is
// validated at startup so a typo fails fast with a clear message instead of
// silently falling back to a default.

export const MINUTE_MS = 60_000;

/** Budget for ordinary tools. */
export const DEFAULT_TOOL_TIMEOUT_MS = 2 * MINUTE_MS;
/** Budget for did_estimate (bootstrap inference, large panels). */
export const ESTIMATE_TIMEOUT_MS = 10 * MINUTE_MS;
/** Budget for did_compare_estimators and did_honest_sensitivity. */
export const LONG_TOOL_TIMEOUT_MS = 15 * MINUTE_MS;
/** Budget for did_robustness, which reruns the estimator once per row. */
export const ROBUSTNESS_TIMEOUT_MS = 30 * MINUTE_MS;
/** Budget for reloading persisted handles into a replacement worker. */
export const RESTORE_TIMEOUT_MS = 10 * MINUTE_MS;

export const GLOBAL_TIMEOUT_ENV = "DID_MCP_TIMEOUT_MS";
export const RECYCLE_AFTER_CALLS_ENV = "DID_MCP_RECYCLE_AFTER_CALLS";
export const R_PATH_ENV = "R_PATH";
export const DEFAULT_R_PATH = "Rscript";

export type Env = Readonly<Record<string, string | undefined>>;

/** Per-tool override, e.g. DID_MCP_TIMEOUT_DID_ESTIMATE_MS. */
export function toolTimeoutEnvName(toolName: string): string {
  return `DID_MCP_TIMEOUT_${toolName.toUpperCase()}_MS`;
}

/** Integer env var >= min; undefined when unset or blank; throws otherwise. */
export function readIntegerEnv(env: Env, name: string, min: number): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`${name} must be an integer >= ${min} (got '${raw}')`);
  }
  return value;
}

/**
 * Time budget for one tool, in ms. The per-tool variable wins over
 * DID_MCP_TIMEOUT_MS, which wins over the tool's own default.
 */
export function resolveToolTimeout(toolName: string, defaultMs: number, env: Env): number {
  return (
    readIntegerEnv(env, toolTimeoutEnvName(toolName), 1) ??
    readIntegerEnv(env, GLOBAL_TIMEOUT_ENV, 1) ??
    defaultMs
  );
}

export type ServerConfig = {
  readonly rPath: string;
  /** Planned recycle after this many tool calls per worker (0 = every call). */
  readonly recycleAfterCalls?: number;
  readonly env: Env;
};

export function readServerConfig(env: Env): ServerConfig {
  return {
    rPath: env[R_PATH_ENV]?.trim() || DEFAULT_R_PATH,
    recycleAfterCalls: readIntegerEnv(env, RECYCLE_AFTER_CALLS_ENV, 0),
    env,
  };
}
