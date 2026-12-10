// ============================================================================
// Call recorder: which R calls enter the replay log, in what order, with what
// params (no R: a fake pool answers every call)
// ============================================================================

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createdResponse, fakePool } from "../test-support/fakePool.js";
import type { InputFile, RpcResponse } from "../types.js";
import {
  NON_REPLAYED_METHODS,
  describeInputFiles,
  recordCalls,
} from "./callRecorder.js";
import { createSessionStore, getRecordedCalls } from "./session.js";
import { scratchDir } from "../test-support/rHarness.js";

const NO_FILES = async (): Promise<readonly InputFile[]> => [];

function setup(respond?: RpcResponse | ((method: string) => RpcResponse)) {
  const store = createSessionStore("s_recorder");
  const inner = fakePool(store, respond as never);
  const pool = recordCalls(store, inner, { describeInputs: NO_FILES });
  return { store, inner, pool };
}

describe("recordCalls", () => {
  it("records successful calls in order with the params unchanged and the handles created", async () => {
    const { store, pool } = setup((method) =>
      method === "load_panel"
        ? createdResponse("panel_1", "panel", "data.frame", { n: 3 })
        : createdResponse("estimate_1", "estimate", "MP", { overall: { att: -0.04 } }),
    );
    const loadParams = { path: "/d/p.csv", id_var: "u", handle_id: "panel_1" };
    const estParams = { panel_id: "panel_1", estimator: "cs", seed: 7, handle_id: "estimate_1" };
    await pool.call("load_panel", loadParams, { createdBy: "did_load_panel" });
    await pool.call("estimate", estParams, { createdBy: "did_estimate" });

    const calls = getRecordedCalls(store);
    expect(calls.map((c) => [c.seq, c.tool, c.method])).toEqual([
      [1, "did_load_panel", "load_panel"],
      [2, "did_estimate", "estimate"],
    ]);
    expect(calls[0].params).toEqual(loadParams);
    expect(calls[1].params).toEqual(estParams);
    expect(calls[1].handlesCreated).toEqual(["estimate_1"]);
    expect(calls[1].result).toMatchObject({ handle: "estimate_1", overall: { att: -0.04 } });
  });

  it("keeps a snapshot of the params: later changes by the caller do not alter the log", async () => {
    const { store, pool } = setup();
    const params: Record<string, unknown> = { a: { b: 1 } };
    await pool.call("check_panel", params, { createdBy: "did_check_panel" });
    (params.a as Record<string, unknown>).b = 2;
    expect(getRecordedCalls(store)[0].params).toEqual({ a: { b: 1 } });
  });

  it("skips maintenance and read-only methods", async () => {
    const { store, inner, pool } = setup();
    for (const method of NON_REPLAYED_METHODS) await pool.call(method, {});
    expect(inner.call).toHaveBeenCalledTimes(NON_REPLAYED_METHODS.length);
    expect(getRecordedCalls(store)).toHaveLength(0);
    expect([...NON_REPLAYED_METHODS].sort()).toEqual(["drop_object", "list_objects", "ping", "restore"]);
  });

  it("skips calls that return an R error or throw", async () => {
    const store = createSessionStore("s_recorder_fail");
    const failing = fakePool(store, { id: 1, error: { code: 1, message: "boom" } });
    const pool = recordCalls(store, failing, { describeInputs: NO_FILES });
    const response = await pool.call("estimate", { handle_id: "estimate_1" }, { createdBy: "did_estimate" });
    expect(response.error?.message).toBe("boom");
    expect(getRecordedCalls(store)).toHaveLength(0);

    const throwing = { call: async () => { throw new Error("timed out"); }, getStatus: failing.getStatus };
    const pool2 = recordCalls(store, throwing, { describeInputs: NO_FILES });
    await expect(pool2.call("estimate", {})).rejects.toThrow("timed out");
    expect(getRecordedCalls(store)).toHaveLength(0);
  });

  it("numbers steps by arrival even when failed calls come between", async () => {
    const store = createSessionStore("s_recorder_seq");
    let n = 0;
    const inner = fakePool(store, () => (++n === 2 ? { id: 1, error: { code: 1, message: "x" } } : { id: 1, result: {} }));
    const pool = recordCalls(store, inner, { describeInputs: NO_FILES });
    await pool.call("check_panel", { k: 1 }, { createdBy: "did_check_panel" });
    await pool.call("check_panel", { k: 2 }, { createdBy: "did_check_panel" });
    await pool.call("check_panel", { k: 3 }, { createdBy: "did_check_panel" });
    expect(getRecordedCalls(store).map((c) => [c.seq, (c.params as { k: number }).k])).toEqual([[1, 1], [2, 3]]);
  });

  it("passes the pool's status through", () => {
    const { inner, pool } = setup();
    expect(pool.getStatus()).toEqual(inner.getStatus());
  });

  it("records the input file's size and SHA-256 when it hashes the load_panel path", async () => {
    const scratch = scratchDir("recorder");
    try {
      const file = join(scratch.path, "p.csv");
      writeFileSync(file, "a,b\n1,2\n");
      const store = createSessionStore("s_recorder_hash");
      const pool = recordCalls(store, fakePool(store));
      await pool.call("load_panel", { path: file, handle_id: "panel_1" }, { createdBy: "did_load_panel" });
      const [call] = getRecordedCalls(store);
      const sha256 = createHash("sha256").update("a,b\n1,2\n").digest("hex");
      expect(call.inputs).toEqual([{ param: "path", path: file, sizeBytes: 8, sha256 }]);
      expect(call.inputError).toBeUndefined();
    } finally {
      scratch.remove();
    }
  });

  it("flags an unreadable input instead of failing the call", async () => {
    const store = createSessionStore("s_recorder_missing");
    const pool = recordCalls(store, fakePool(store));
    const response = await pool.call("load_panel", { path: "/no/such/file.csv" }, { createdBy: "did_load_panel" });
    expect(response.error).toBeUndefined();
    const [call] = getRecordedCalls(store);
    expect(call.inputs).toEqual([]);
    expect(call.inputError).toContain("file.csv");
  });
});

describe("describeInputFiles", () => {
  it("only inspects methods that read files", async () => {
    expect(await describeInputFiles("estimate", { path: "/x" })).toEqual([]);
  });
});
