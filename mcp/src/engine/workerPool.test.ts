// ============================================================================
// WorkerPool with real R workers: queueing, timeouts, recycling, persistence
// ============================================================================
// Every test starts its own pool (active + standby R worker) on a bridge.R
// wrapper that adds a test_sleep method.

import { randomBytes } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  R_PATH,
  R_TEST_TIMEOUT_MS,
  SKIP_R_TESTS,
  type ScratchDir,
  isPidAlive,
  scratchDir,
  waitFor,
  writeSleepBridge,
  writeTinyPanel,
} from "../test-support/rHarness.js";
import type { RpcMethod } from "../types.js";
import { RCallTimeoutError } from "./RWorker.js";
import { type SessionStore, createSessionStore, getHandle } from "./session.js";
import { type WorkerPoolConfig, WorkerPool } from "./workerPool.js";

const TEST_SLEEP = "test_sleep" as RpcMethod;
const TEST_WRITE_OUTPUT = "test_write_output" as RpcMethod;
const EXIT_WAIT_MS = 5_000;

describe.skipIf(SKIP_R_TESTS)("WorkerPool with real R workers", () => {
  let scratch: ScratchDir;
  let sleepBridge: string;
  let panelCsv: string;
  let pool: WorkerPool | null = null;
  let log: ReturnType<typeof vi.spyOn>;

  beforeAll(() => {
    scratch = scratchDir("pool");
    sleepBridge = writeSleepBridge(scratch.path);
    panelCsv = writeTinyPanel(scratch.path);
  });
  afterAll(() => scratch.remove());
  afterEach(async () => {
    await pool?.stop();
    pool = null;
    log.mockRestore();
  });

  async function startPool(config: Partial<WorkerPoolConfig> = {}): Promise<{ pool: WorkerPool; store: SessionStore }> {
    log = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createSessionStore("s_pooltest_" + randomBytes(4).toString("hex"));
    pool = new WorkerPool(store, { rPath: R_PATH, bridgeScript: sleepBridge, ...config });
    await pool.start();
    return { pool, store };
  }

  async function loadPanel(p: WorkerPool): Promise<void> {
    const response = await p.call(
      "load_panel",
      { path: panelCsv, id_var: "id", time_var: "year", treat_timing_var: "g", treat_var: "", outcome_var: "y", handle_id: "panel_1" },
      { createdBy: "did_load_panel" },
    );
    expect(response.error).toBeUndefined();
  }

  async function listObjects(p: WorkerPool): Promise<{ objects: string[]; workerId: string }> {
    const response = await p.call("list_objects", {});
    return { objects: (response.result as { objects: string[] }).objects, workerId: response.workerId };
  }

  // A call sent while the kill is in flight fails ("R worker crashed"); the
  // tests wait until the pool has seen the exit, as a client retry would.
  function killActiveWorker(p: WorkerPool): void {
    process.kill(p.getStatus().activePid!, "SIGKILL");
  }

  function loggedReplacement(reason: string): boolean {
    return log.mock.calls.some(([line]) => String(line).startsWith(`[WorkerPool] ${reason}: worker`));
  }

  it("starts each call's timer when it is sent, not when it is queued", async () => {
    const { pool: p } = await startPool();
    // Run back to back, the second call ends ~2.4 s after both were queued,
    // past the 2 s budget, but only ~1.2 s after it was sent.
    const calls = [p.call(TEST_SLEEP, { seconds: 1.2 }, { timeoutMs: 2_000 }), p.call(TEST_SLEEP, { seconds: 1.2 }, { timeoutMs: 2_000 })];
    expect(p.getStatus().queuedCalls).toBeGreaterThanOrEqual(1);
    const responses = await Promise.all(calls);
    expect(responses.map((r) => r.error)).toEqual([undefined, undefined]);
    expect(responses[0].workerId).toBe(responses[1].workerId);
  }, R_TEST_TIMEOUT_MS);

  it("replaces a timed-out worker and restores the session's handles", async () => {
    const { pool: p, store } = await startPool();
    await loadPanel(p);
    const before = p.getStatus();

    await expect(p.call(TEST_SLEEP, { seconds: 30 }, { timeoutMs: 500 })).rejects.toBeInstanceOf(RCallTimeoutError);
    await waitFor(() => !isPidAlive(before.activePid!), EXIT_WAIT_MS, "the timed-out worker to die");

    const { objects, workerId } = await listObjects(p);
    expect(objects).toContain("panel_1");
    expect(workerId).not.toBe(before.activeWorkerId);
    expect(p.getStatus().activePid).toBe(before.standbyPid);
    expect(getHandle(store, "panel_1")?.workerId).toBe(workerId);
    expect(loggedReplacement("timeout")).toBe(true);
  }, R_TEST_TIMEOUT_MS);

  it("restores written-through handles after the active worker is killed externally", async () => {
    const { pool: p, store } = await startPool();
    await loadPanel(p);
    const before = p.getStatus();

    killActiveWorker(p);
    await waitFor(() => p.getStatus().activePid === null, EXIT_WAIT_MS, "the pool to see the worker exit");
    expect(isPidAlive(before.activePid!)).toBe(false);

    const { objects, workerId } = await listObjects(p);
    expect(objects).toEqual(["panel_1"]);
    expect(workerId).not.toBe(before.activeWorkerId);
    expect(getHandle(store, "panel_1")?.persistenceClass).toBe("serializable");
    expect(loggedReplacement("crash")).toBe(true);
  }, R_TEST_TIMEOUT_MS);

  it("does not resurrect a dropped handle", async () => {
    const { pool: p } = await startPool();
    await loadPanel(p);
    const dropped = await p.call("drop_object", { handle: "panel_1" });
    expect(dropped.result).toMatchObject({ freed: true });

    killActiveWorker(p);
    await waitFor(() => p.getStatus().activePid === null, EXIT_WAIT_MS, "the pool to see the worker exit");
    const { objects } = await listObjects(p);
    expect(objects).toEqual([]);
  }, R_TEST_TIMEOUT_MS);

  it("keeps handles across planned recycles", async () => {
    const { pool: p } = await startPool({ recycleAfterCalls: 1 });
    await loadPanel(p);
    const first = p.getStatus().activeWorkerId;
    const { objects, workerId } = await listObjects(p);
    expect(objects).toEqual(["panel_1"]);
    expect(workerId).not.toBe(first);
    expect(loggedReplacement("planned recycle")).toBe(true);
  }, R_TEST_TIMEOUT_MS);

  it("keeps plot and report files in a directory that outlives recycled workers", async () => {
    const { pool: p } = await startPool({ recycleAfterCalls: 1 });
    const { outputDir } = p.getStatus();
    const written = await p.call(TEST_WRITE_OUTPUT, { kind: "did-mcp-plots", name: "plot_1.png" });
    const path = (written.result as { path: string }).path;
    expect(path.startsWith(outputDir)).toBe(true);

    await p.call("ping", {}); // planned recycle: the writer exits and R deletes its tempdir()
    await p.stop();
    pool = null;
    expect(existsSync(path)).toBe(true);
    rmSync(outputDir, { recursive: true, force: true });
  }, R_TEST_TIMEOUT_MS);

  it("stop() ends both workers, rejects new calls and deletes the session directory", async () => {
    const { pool: p } = await startPool();
    await loadPanel(p);
    const { activePid, standbyPid } = p.getStatus();
    const dir = p.sessionDirPath;
    expect(existsSync(dir)).toBe(true);

    await p.stop();
    pool = null;
    expect([activePid, standbyPid].some((pid) => pid !== null && isPidAlive(pid))).toBe(false);
    expect(existsSync(dir)).toBe(false);
    await expect(p.call("ping", {})).rejects.toThrow("Worker pool is stopped");
  }, R_TEST_TIMEOUT_MS);
});
