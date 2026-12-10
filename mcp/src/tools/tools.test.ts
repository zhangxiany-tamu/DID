// ============================================================================
// Tool handlers: argument forwarding, handle checks, R-error envelopes (no R)
// ============================================================================
// Replaces the per-tool executeDid* tests. Calls go through the registry, so
// validation and handler wiring are tested together; a fake pool stands in
// for R and registers created handles the way the real pool does.

import { describe, expect, it } from "vitest";
import { createSessionStore } from "../engine/session.js";
import { createdResponse, fakePool, seedHandle, seedPanel } from "../test-support/fakePool.js";
import type { DidToolResult, RpcResponse } from "../types.js";
import { DID_TOOLS } from "./index.js";
import { createToolRegistry } from "./registry.js";

const registry = createToolRegistry(DID_TOOLS, {});

function setup(respond?: RpcResponse) {
  const store = createSessionStore("s_tools");
  const pool = fakePool(store, respond);
  return { store, pool, call: (name: string, args: unknown) => registry.call(name, args, { store, pool }) };
}

function body(result: DidToolResult): Record<string, unknown> {
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

describe("did_load_panel", () => {
  it("forwards the column schema, reserves a panel id and registers the handle", async () => {
    const response = createdResponse("panel_1", "panel", "data.frame");
    const withSchema = {
      ...response,
      objectsCreated: [{ ...response.objectsCreated![0], schema: { id_var: "unit", outcome_var: "y" } }],
    };
    const { store, pool, call } = setup(withSchema);
    const res = await call("did_load_panel", {
      path: "/data/panel.csv",
      id_var: "unit",
      time_var: "year",
      treat_timing_var: "gname",
      outcome_var: "y",
    });
    expect(res.isError).toBeFalsy();
    expect(pool.call).toHaveBeenCalledWith(
      "load_panel",
      {
        path: "/data/panel.csv",
        id_var: "unit",
        time_var: "year",
        treat_timing_var: "gname",
        treat_var: "",
        outcome_var: "y",
        handle_id: "panel_1",
      },
      { timeoutMs: 120_000, createdBy: "did_load_panel" },
    );
    expect(store.getState().handles.get("panel_1")?.schema?.outcome_var).toBe("y");
  });

  it("returns an R error with its code and registers nothing", async () => {
    const { store, call } = setup({ id: 1, error: { code: 3, message: "column not found: yy", traceback: "read_panel()" } });
    const res = await call("did_load_panel", { path: "/x.csv", id_var: "u", time_var: "t", treat_timing_var: "g" });
    expect(res.isError).toBe(true);
    expect(body(res)).toMatchObject({ error: true, message: "column not found: yy", code: 3, traceback: "read_panel()" });
    expect(store.getState().handles.size).toBe(0);
  });
});

describe("did_estimate", () => {
  it("errors before R when the panel handle is missing or of the wrong type", async () => {
    const { store, pool, call } = setup();
    const missing = await call("did_estimate", { panel_id: "panel_9", estimator: "cs" });
    expect(body(missing).message).toBe("panel handle 'panel_9' not found");
    const estimateId = seedHandle(store, "estimate", "MP");
    const wrongType = await call("did_estimate", { panel_id: estimateId, estimator: "cs" });
    expect(body(wrongType).message).toContain("has type estimate, expected panel");
    expect(pool.call).not.toHaveBeenCalled();
  });

  it("forwards panel columns, the default base_period and the seed", async () => {
    const { store, pool, call } = setup(createdResponse("estimate_1", "estimate", "MP", { overall: { att: -0.04 } }));
    const panelId = seedPanel(store);
    const res = await call("did_estimate", { panel_id: panelId, estimator: "cs", seed: 42 });
    expect(res.isError).toBeFalsy();
    const [method, params, options] = pool.call.mock.calls[0];
    expect(method).toBe("estimate");
    expect(params).toEqual({
      panel_id: panelId,
      handle_id: "estimate_1",
      estimator: "cs",
      id_var: "unit",
      time_var: "year",
      treat_timing_var: "gname",
      treat_var: "",
      outcome_var: "y",
      xformla_vars: [],
      base_period: "universal",
      seed: 42,
    });
    expect(options).toEqual({ timeoutMs: 600_000, createdBy: "did_estimate" });
    expect(store.getState().handles.get("estimate_1")).toMatchObject({ type: "estimate", createdBy: "did_estimate" });
    expect(body(res)).toMatchObject({ overall: { att: -0.04 }, warnings: [], stdout: [] });
  });

  it("requires an outcome when the panel has none", async () => {
    const { store, call } = setup();
    const panelId = seedHandle(store, "panel", "data.frame", { id_var: "u", time_var: "t", treat_timing_var: "g" });
    const res = await call("did_estimate", { panel_id: panelId, estimator: "sa" });
    expect(body(res).message).toContain("did_estimate: outcome_var is required");
  });
});

describe("Step 3-5 tools", () => {
  it("did_compare_estimators reserves one estimate id per estimator", async () => {
    const { store, pool, call } = setup();
    const panelId = seedPanel(store);
    await call("did_compare_estimators", { panel_id: panelId, estimators: ["cs", "sa"], max_e: 3 });
    expect(pool.call.mock.calls[0][1]).toMatchObject({ handle_ids: ["estimate_1", "estimate_2"], max_e: 3 });
    expect(pool.call.mock.calls[0][2]?.timeoutMs).toBe(900_000);
    const empty = await call("did_compare_estimators", { panel_id: panelId, estimators: [] });
    expect(body(empty).message).toContain("argument 'estimators'");
  });

  it("did_drdid forwards the bootstrap options and the seed", async () => {
    const { store, pool, call } = setup();
    const panelId = seedPanel(store);
    await call("did_drdid", { panel_id: panelId, time_values: [1, 2], boot: true, nboot: 199, seed: 11 });
    expect(pool.call.mock.calls[0][0]).toBe("drdid");
    expect(pool.call.mock.calls[0][1]).toMatchObject({ boot: true, nboot: 199, seed: 11, time_values: [1, 2] });
    const badSeed = await call("did_drdid", { panel_id: panelId, boot: true, seed: 0.5 });
    expect(body(badSeed).message).toContain("argument 'seed'");
  });

  it("did_compare_estimators forwards base_period (default universal) and the seed like did_estimate", async () => {
    const { store, pool, call } = setup();
    const panelId = seedPanel(store);
    await call("did_compare_estimators", { panel_id: panelId, estimators: ["cs", "staggered"], seed: 7 });
    expect(pool.call.mock.calls[0][1]).toMatchObject({ base_period: "universal", seed: 7 });
    await call("did_compare_estimators", { panel_id: panelId, estimators: ["cs"], base_period: "varying" });
    expect(pool.call.mock.calls[1][1]).toMatchObject({ base_period: "varying" });
    expect(pool.call.mock.calls[1][1]).not.toHaveProperty("seed");
    const badSeed = await call("did_compare_estimators", { panel_id: panelId, estimators: ["cs"], seed: 1.5 });
    expect(body(badSeed).message).toContain("argument 'seed'");
    const badBase = await call("did_compare_estimators", { panel_id: panelId, estimators: ["cs"], base_period: "short" });
    expect(body(badBase).message).toContain("argument 'base_period'");
  });

  it("did_robustness forwards the base specification and vary, and reserves no handle", async () => {
    const { store, pool, call } = setup();
    const panelId = seedPanel(store);
    await call("did_robustness", { panel_id: panelId, vary: ["cluster", "drop_cohort"], cluster_var: "state", seed: 7 });
    const [method, params, options] = pool.call.mock.calls[0];
    expect(method).toBe("robustness");
    expect(params).toMatchObject({
      estimator: "cs", vary: ["cluster", "drop_cohort"], cluster_var: "state", seed: 7,
      base_period: "universal", xformla_vars: [],
    });
    expect(params).not.toHaveProperty("handle_id");
    expect(options?.timeoutMs).toBe(1_800_000);
    const unknown = await call("did_robustness", { panel_id: panelId, vary: ["base_period"] });
    expect(body(unknown).message).toContain("argument 'vary[0]'");
    const empty = await call("did_robustness", { panel_id: panelId, vary: [] });
    expect(body(empty).message).toContain("argument 'vary'");
    expect(pool.call).toHaveBeenCalledTimes(1);
  });

  it("did_extract_event_study forwards trimming bounds", async () => {
    const { store, pool, call } = setup(createdResponse("event_study_1", "event_study", "list"));
    const estimateId = seedHandle(store, "estimate", "MP");
    await call("did_extract_event_study", { estimate_id: estimateId, min_e: -4, max_e: 4 });
    expect(pool.call.mock.calls[0][1]).toEqual({
      estimate_id: estimateId,
      handle_id: "event_study_1",
      min_e: -4,
      max_e: 4,
    });
    expect(store.getState().handles.get("event_study_1")?.type).toBe("event_study");
  });

  it("did_honest_sensitivity forwards target, l_vec, refine_breakdown and defaults", async () => {
    const { store, pool, call } = setup(createdResponse("honest_result_1", "honest_result", "honest_did_result"));
    const esId = seedHandle(store, "event_study", "list");
    await call("did_honest_sensitivity", { event_study_id: esId, Mbarvec: [0.5, 1] });
    expect(pool.call.mock.calls[0][1]).toEqual({
      event_study_id: esId,
      handle_id: "honest_result_1",
      Mbarvec: [0.5, 1],
      refine_breakdown: true,
    });
    await call("did_honest_sensitivity", {
      event_study_id: esId,
      target: "first_post",
      l_vec: [0.25, 0.75],
      refine_breakdown: false,
    });
    expect(pool.call.mock.calls[1][1]).toMatchObject({ target: "first_post", l_vec: [0.25, 0.75], refine_breakdown: false });
    await call("did_honest_sensitivity", { event_study_id: esId, target: "overall_att" });
    expect(pool.call.mock.calls[2][1]).toMatchObject({ target: "overall_att" });
    const wrongSource = await call("did_honest_sensitivity", { event_study_id: seedHandle(store, "estimate", "MP") });
    expect(wrongSource.isError).toBe(true);
    expect(pool.call).toHaveBeenCalledTimes(3);
  });

  it("did_power_analysis forwards target_powers", async () => {
    const { store, pool, call } = setup();
    const esId = seedHandle(store, "event_study", "list");
    await call("did_power_analysis", { event_study_id: esId, target_powers: [0.8] });
    expect(pool.call.mock.calls[0][1]).toEqual({ event_study_id: esId, handle_id: "power_result_1", target_powers: [0.8] });
  });

  it("did_power_analysis forwards the target for the implied bias and rejects an unknown one", async () => {
    const { store, pool, call } = setup();
    const esId = seedHandle(store, "event_study", "list");
    await call("did_power_analysis", { event_study_id: esId, target: "post_average" });
    expect(pool.call.mock.calls[0][1]).toMatchObject({ target: "post_average" });
    const bad = await call("did_power_analysis", { event_study_id: esId, target: "last" });
    expect(bad.isError).toBe(true);
    expect(pool.call).toHaveBeenCalledTimes(1);
  });

  it("did_power_analysis forwards the seed and rejects a fractional one", async () => {
    const { store, pool, call } = setup();
    const esId = seedHandle(store, "event_study", "list");
    await call("did_power_analysis", { event_study_id: esId, seed: 11 });
    expect(pool.call.mock.calls[0][1]).toMatchObject({ seed: 11 });
    const bad = await call("did_power_analysis", { event_study_id: esId, seed: 1.5 });
    expect(body(bad).message).toContain("argument 'seed'");
  });
});

describe("plots, reports and the session", () => {
  it("did_plot accepts event_study and honest_result sources only", async () => {
    const { store, pool, call } = setup(createdResponse("plot_1", "plot", "plot_file"));
    const rejected = await call("did_plot", { source_id: seedPanel(store) });
    expect(body(rejected).message).toContain("expected event_study or honest_result");
    const esId = seedHandle(store, "event_study", "list");
    await call("did_plot", { source_id: esId, title: "ES" });
    expect(pool.call).toHaveBeenCalledWith("plot", { source_id: esId, handle_id: "plot_1", title: "ES" }, expect.anything());
    expect(store.getState().handles.get("plot_1")?.persistenceClass).toBe("serializable");
  });

  it("did_report passes the TS handle type map", async () => {
    const { store, pool, call } = setup(createdResponse("report_1", "report", "report"));
    const panelId = seedPanel(store);
    await call("did_report", {});
    expect(pool.call.mock.calls[0][1]).toEqual({ handle_id: "report_1", handle_types: { [panelId]: "panel" } });
  });

  it("did_plot_rollout needs an outcome unless only the rollout is drawn", async () => {
    const { store, pool, call } = setup();
    const panelId = seedHandle(store, "panel", "data.frame", { id_var: "u", time_var: "t", treat_timing_var: "g" });
    const res = await call("did_plot_rollout", { panel_id: panelId });
    expect(body(res).message).toContain("outcome_var is required");
    await call("did_plot_rollout", { panel_id: panelId, plot_type: "rollout" });
    expect(pool.call.mock.calls[0][1]).toMatchObject({ plot_type: "rollout", handle_id_rollout: "plot_1" });
    expect(pool.call.mock.calls[0][1]).not.toHaveProperty("handle_id_outcome");
  });

  it("did_session drop frees the R object and the TS handle", async () => {
    const { store, pool, call } = setup({ id: 1, result: { handle: "panel_1", freed: true } });
    const panelId = seedPanel(store);
    const res = await call("did_session", { action: "drop", id: panelId });
    expect(body(res)).toEqual({ dropped: panelId, freedInR: true, droppedInTs: true });
    expect(pool.call).toHaveBeenCalledWith("drop_object", { handle: panelId }, expect.anything());
    expect(store.getState().handles.size).toBe(0);
    const again = await call("did_session", { action: "drop", id: panelId });
    expect(body(again).message).toBe(`handle '${panelId}' not found`);
  });

  it("did_session status reports the pool state", async () => {
    const { call } = setup();
    const res = await call("did_session", { action: "status" });
    expect(body(res)).toMatchObject({ handleCount: 0, pool: { activeWorkerId: "w_fake" } });
  });
});
