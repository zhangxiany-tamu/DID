// ============================================================================
// Environment configuration: integer parsing, timeout precedence, R path
// ============================================================================

import { describe, expect, it } from "vitest";
import { readIntegerEnv, readServerConfig, resolveToolTimeout, toolTimeoutEnvName } from "./config.js";

describe("readIntegerEnv", () => {
  it("treats unset and blank values as not provided", () => {
    expect(readIntegerEnv({}, "X", 1)).toBeUndefined();
    expect(readIntegerEnv({ X: "  " }, "X", 1)).toBeUndefined();
  });

  it("parses integers at or above the minimum", () => {
    expect(readIntegerEnv({ X: " 250 " }, "X", 1)).toBe(250);
    expect(readIntegerEnv({ X: "0" }, "X", 0)).toBe(0);
  });

  it.each(["abc", "1.5", "-3", "0", "1e400"])("rejects %s with a message naming the variable", (raw) => {
    expect(() => readIntegerEnv({ X: raw }, "X", 1)).toThrow(`X must be an integer >= 1 (got '${raw}')`);
  });
});

describe("resolveToolTimeout", () => {
  it("builds the per-tool variable name", () => {
    expect(toolTimeoutEnvName("did_honest_sensitivity")).toBe("DID_MCP_TIMEOUT_DID_HONEST_SENSITIVITY_MS");
  });

  it("prefers the per-tool variable, then the global one, then the default", () => {
    const env = { DID_MCP_TIMEOUT_MS: "5000", DID_MCP_TIMEOUT_DID_PLOT_MS: "7000" };
    expect(resolveToolTimeout("did_plot", 1, env)).toBe(7000);
    expect(resolveToolTimeout("did_ping", 1, env)).toBe(5000);
    expect(resolveToolTimeout("did_ping", 1, {})).toBe(1);
  });
});

describe("readServerConfig", () => {
  it("defaults to Rscript on the PATH and the pool's own recycle policy", () => {
    expect(readServerConfig({})).toEqual({ rPath: "Rscript", recycleAfterCalls: undefined, env: {} });
    expect(readServerConfig({ R_PATH: "  " }).rPath).toBe("Rscript");
  });

  it("reads R_PATH and DID_MCP_RECYCLE_AFTER_CALLS", () => {
    const config = readServerConfig({ R_PATH: "/opt/R/bin/Rscript", DID_MCP_RECYCLE_AFTER_CALLS: "1" });
    expect(config.rPath).toBe("/opt/R/bin/Rscript");
    expect(config.recycleAfterCalls).toBe(1);
  });

  it("fails fast on an invalid recycle count", () => {
    expect(() => readServerConfig({ DID_MCP_RECYCLE_AFTER_CALLS: "often" })).toThrow("DID_MCP_RECYCLE_AFTER_CALLS");
  });
});
