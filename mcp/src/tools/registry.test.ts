// ============================================================================
// Tool registry: listing, strict argument validation, time budgets, envelopes
// ============================================================================

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DEFAULT_TOOL_TIMEOUT_MS, ESTIMATE_TIMEOUT_MS, LONG_TOOL_TIMEOUT_MS } from "../config.js";
import { RCallTimeoutError } from "../engine/RWorker.js";
import { createSessionStore } from "../engine/session.js";
import { fakePool, seedHandle, seedPanel } from "../test-support/fakePool.js";
import type { DidToolResult } from "../types.js";
import { ToolInputError } from "./common.js";
import { DID_TOOLS } from "./index.js";
import { ADDITIVE, READ_ONLY, createToolRegistry, defineTool } from "./registry.js";

const EXPECTED_TOOL_NAMES = [
  "did_ping",
  "did_session",
  "did_load_panel",
  "did_check_panel",
  "did_profile_design",
  "did_recode_never_treated",
  "did_plot_rollout",
  "did_estimate",
  "did_compare_estimators",
  "did_robustness",
  "did_extract_event_study",
  "did_honest_sensitivity",
  "did_power_analysis",
  "did_diagnose_twfe",
  "did_plot",
  "did_drdid",
  "did_report",
  "did_export_replay",
];

function setup(env: Record<string, string> = {}) {
  const registry = createToolRegistry(DID_TOOLS, env);
  const store = createSessionStore("s_registry");
  const pool = fakePool(store);
  return { registry, store, pool, deps: { store, pool } };
}

function payload(result: DidToolResult): Record<string, unknown> {
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe("text");
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

describe("tool list", () => {
  it("lists the 18 tools in the documented order", () => {
    const { registry } = setup();
    expect(registry.names).toEqual(EXPECTED_TOOL_NAMES);
    expect(registry.list().map((tool) => tool.name)).toEqual(EXPECTED_TOOL_NAMES);
  });

  it("publishes strict JSON Schemas with descriptions", () => {
    const { registry } = setup();
    for (const tool of registry.list()) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.description.length).toBeGreaterThan(40);
    }
  });

  it("marks only did_ping, did_check_panel and did_robustness read-only", () => {
    const { registry } = setup();
    const readOnly = registry.list().filter((tool) => tool.annotations.readOnlyHint);
    expect(readOnly.map((tool) => tool.name)).toEqual(["did_ping", "did_check_panel", "did_robustness"]);
    const session = registry.list().find((tool) => tool.name === "did_session");
    expect(session?.annotations.destructiveHint).toBe(true);
  });

  it("documents the new did_estimate, did_honest_sensitivity and did_power_analysis arguments", () => {
    const { registry } = setup();
    const props = (name: string) =>
      registry.list().find((tool) => tool.name === name)?.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(props("did_estimate").base_period).toMatchObject({ enum: ["universal", "varying"], default: "universal" });
    expect(props("did_estimate").seed).toMatchObject({ type: "integer" });
    // No schema default: R picks overall_att when the event study records its composition.
    expect(props("did_honest_sensitivity").target).toMatchObject({ enum: ["overall_att", "post_average", "first_post"] });
    expect(props("did_honest_sensitivity").target).not.toHaveProperty("default");
    expect(props("did_power_analysis").target).toMatchObject({ enum: ["overall_att", "post_average", "first_post"] });
    expect(props("did_honest_sensitivity").l_vec).toMatchObject({ type: "array" });
    expect(props("did_honest_sensitivity").refine_breakdown).toMatchObject({ type: "boolean", default: true });
    expect(props("did_power_analysis").alpha).toBeUndefined();
  });

  it("defines breakdown_M as the largest tested M whose CI excludes zero", () => {
    const honest = DID_TOOLS.find((tool) => tool.name === "did_honest_sensitivity");
    expect(honest?.description).toContain("largest tested M whose robust CI excludes zero");
    expect(honest?.description).not.toContain("smallest M");
  });
});

describe("argument validation", () => {
  it("names an unknown argument and lists the allowed ones", async () => {
    const { registry, deps, pool } = setup();
    const result = await registry.call(
      "did_power_analysis",
      { event_study_id: "event_study_1", target_power: [0.8] },
      deps,
    );
    expect(result.isError).toBe(true);
    const body = payload(result);
    expect(body.message).toContain("unknown argument 'target_power'");
    expect(body.message).toContain("allowed: event_study_id, target_powers, reference_period, deltatrue");
    expect(body.invalid_arguments).toBe(true);
    expect(pool.call).not.toHaveBeenCalled();
  });

  it("names an argument with the wrong type", async () => {
    const { registry, deps, pool } = setup();
    const result = await registry.call("did_extract_event_study", { estimate_id: "estimate_1", min_e: "five" }, deps);
    expect(result.isError).toBe(true);
    expect(payload(result).message).toMatch(/argument 'min_e': Invalid input: expected (int|number), received string/);
    expect(pool.call).not.toHaveBeenCalled();
  });

  it("reports a missing required argument", async () => {
    const { registry, deps } = setup();
    const result = await registry.call("did_estimate", { estimator: "cs" }, deps);
    expect(payload(result).message).toContain("argument 'panel_id' is required");
  });

  it("rejects bad enum values, non-integers and out-of-range numbers", async () => {
    const { registry, deps } = setup();
    const badEnum = await registry.call("did_estimate", { panel_id: "panel_1", estimator: "twfe" }, deps);
    expect(payload(badEnum).message).toContain("argument 'estimator'");
    const fractionalSeed = await registry.call("did_estimate", { panel_id: "panel_1", estimator: "cs", seed: 1.5 }, deps);
    expect(payload(fractionalSeed).message).toContain("argument 'seed'");
    const badPower = await registry.call("did_power_analysis", { event_study_id: "e", target_powers: [0.8, 1.2] }, deps);
    expect(payload(badPower).message).toContain("argument 'target_powers[1]'");
  });

  it("rejects the removed did_power_analysis alpha argument", async () => {
    const { registry, deps } = setup();
    const result = await registry.call("did_power_analysis", { event_study_id: "e", alpha: 0.05 }, deps);
    expect(payload(result).message).toContain("unknown argument 'alpha'");
  });

  it("treats null arguments as omitted", async () => {
    const { registry, store, deps, pool } = setup();
    const esId = seedHandle(store, "estimate", "MP");
    const result = await registry.call("did_extract_event_study", { estimate_id: esId, min_e: null }, deps);
    expect(result.isError).toBeFalsy();
    expect(pool.call.mock.calls[0][1]).not.toHaveProperty("min_e");
  });

  it("returns an unknown tool as a JSON error naming the available tools", async () => {
    const { registry, deps } = setup();
    const body = payload(await registry.call("did_magic", {}, deps));
    expect(body.message).toBe("Unknown tool: did_magic");
    expect(body.available_tools).toEqual(EXPECTED_TOOL_NAMES);
  });
});

describe("time budgets", () => {
  it("uses 2 min by default, 10 min for did_estimate and 15 min for the long tools", () => {
    const { registry } = setup();
    expect(registry.timeoutFor("did_ping")).toBe(DEFAULT_TOOL_TIMEOUT_MS);
    expect(registry.timeoutFor("did_load_panel")).toBe(120_000);
    expect(registry.timeoutFor("did_estimate")).toBe(ESTIMATE_TIMEOUT_MS);
    expect(registry.timeoutFor("did_estimate")).toBe(600_000);
    expect(registry.timeoutFor("did_compare_estimators")).toBe(LONG_TOOL_TIMEOUT_MS);
    expect(registry.timeoutFor("did_honest_sensitivity")).toBe(900_000);
  });

  it("lets a per-tool variable beat the global one, which beats the default", () => {
    const { registry } = setup({ DID_MCP_TIMEOUT_MS: "30000", DID_MCP_TIMEOUT_DID_ESTIMATE_MS: "45000" });
    expect(registry.timeoutFor("did_ping")).toBe(30_000);
    expect(registry.timeoutFor("did_estimate")).toBe(45_000);
  });

  it("fails fast on an invalid timeout variable", () => {
    expect(() => createToolRegistry(DID_TOOLS, { DID_MCP_TIMEOUT_DID_PLOT_MS: "10s" })).toThrow(
      "DID_MCP_TIMEOUT_DID_PLOT_MS must be an integer >= 1 (got '10s')",
    );
  });

  it("passes the effective budget to the pool", async () => {
    const { registry, store, deps, pool } = setup({ DID_MCP_TIMEOUT_DID_EXTRACT_EVENT_STUDY_MS: "1234" });
    const esId = seedHandle(store, "estimate", "MP");
    await registry.call("did_extract_event_study", { estimate_id: esId }, deps);
    expect(pool.call.mock.calls[0][2]).toEqual({ timeoutMs: 1234, createdBy: "did_extract_event_study" });
  });
});

describe("result envelopes", () => {
  const probe = (error: Error) =>
    defineTool({
      name: "probe",
      description: "test tool",
      inputSchema: z.strictObject({}),
      annotations: ADDITIVE,
      handler: async () => {
        throw error;
      },
    });

  it("serializes results compactly", async () => {
    const { registry, deps, store } = setup();
    seedPanel(store);
    const result = await registry.call("did_session", { action: "list" }, deps);
    expect(result.content[0].text).not.toContain("\n");
    expect(payload(result).handleCount).toBe(1);
  });

  it("reports input errors without a 'failed' prefix", async () => {
    const registry = createToolRegistry([probe(new ToolInputError("panel handle 'p' not found"))], {});
    const result = await registry.call("probe", {}, setup().deps);
    expect(payload(result).message).toBe("panel handle 'p' not found");
  });

  it("explains a timeout and how to raise the limit", async () => {
    const registry = createToolRegistry([probe(new RCallTimeoutError("estimate", 5000))], { DID_MCP_TIMEOUT_PROBE_MS: "5000" });
    const body = payload(await registry.call("probe", {}, setup().deps));
    expect(body.message).toContain("probe timed out after 5 s. The R worker was restarted");
    expect(body.message).toContain("DID_MCP_TIMEOUT_PROBE_MS");
    expect(body.timeout_ms).toBe(5000);
  });

  it("wraps unexpected errors as '<tool> failed'", async () => {
    const registry = createToolRegistry([probe(new Error("Worker pool stopped"))], {});
    const result = await registry.call("probe", {}, setup().deps);
    expect(result.isError).toBe(true);
    expect(payload(result).message).toBe("probe failed: Worker pool stopped");
  });

  it("rejects duplicate tool names", () => {
    const tool = probe(new Error("x"));
    expect(() => createToolRegistry([tool, tool], {})).toThrow("Duplicate tool names");
  });

  it("exports annotation presets that state their intent", () => {
    expect(READ_ONLY.readOnlyHint).toBe(true);
    expect(ADDITIVE).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });
});
