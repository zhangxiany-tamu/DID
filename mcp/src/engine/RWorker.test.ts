// ============================================================================
// RWorker + bridge.R: transport, precision, tracebacks, timeouts (real R)
// ============================================================================

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  R_PATH,
  R_TEST_TIMEOUT_MS,
  SKIP_R_TESTS,
  type ScratchDir,
  scratchDir,
  writeSleepBridge,
} from "../test-support/rHarness.js";
import { RCallTimeoutError, RWorker, STDERR_BUFFER_MAX_CHARS, appendCapped } from "./RWorker.js";

describe("appendCapped", () => {
  it("keeps only the last max characters", () => {
    expect(appendCapped("abc", "def", 4)).toBe("cdef");
    expect(appendCapped("", "xy", 4)).toBe("xy");
  });

  it("caps the stderr buffer at 64 KB by default", () => {
    const big = "x".repeat(STDERR_BUFFER_MAX_CHARS);
    const out = appendCapped(big, "TAIL");
    expect(out).toHaveLength(STDERR_BUFFER_MAX_CHARS);
    expect(out.endsWith("TAIL")).toBe(true);
    expect(STDERR_BUFFER_MAX_CHARS).toBe(64 * 1024);
  });
});

describe.skipIf(SKIP_R_TESTS)("RWorker with a real R bridge", () => {
  let scratch: ScratchDir;
  let worker: RWorker | null = null;

  beforeAll(() => {
    scratch = scratchDir("rworker");
  });
  afterAll(() => scratch.remove());
  afterEach(async () => {
    await worker?.kill();
    worker = null;
  });

  async function startWorker(bridgeScript?: string): Promise<RWorker> {
    worker = new RWorker({ rPath: R_PATH, timeoutMs: 30_000, bridgeScript });
    await worker.start();
    return worker;
  }

  it("answers several requests written at once (no lost stdin lines)", async () => {
    const w = await startWorker();
    const echoes = ["a", "b", "c", "d", "e"];
    const responses = await Promise.all(echoes.map((echo) => w.call("ping", { echo })));
    expect(responses.map((r) => (r.result as { echo: string }).echo)).toEqual(echoes);
  }, R_TEST_TIMEOUT_MS);

  it("returns doubles at full precision", async () => {
    const w = await startWorker();
    const values = [4.56e-5, 0.000123, 0.1234567890123, 123456.789012];
    const responses = await Promise.all(values.map((echo) => w.call("ping", { echo })));
    expect(responses.map((r) => (r.result as { echo: number }).echo)).toEqual(values);
  }, R_TEST_TIMEOUT_MS);

  it("reports where an R error happened", async () => {
    const w = await startWorker();
    const response = await w.call("check_panel", { panel_id: "panel_404" });
    expect(response.error?.code).toBe(1);
    expect(response.error?.traceback).toContain("get_object");
    expect(response.error?.traceback).not.toMatch(/^(tryCatch|withCallingHandlers)\(/m);
  }, R_TEST_TIMEOUT_MS);

  it("starts the timer when the request is sent and rejects with RCallTimeoutError", async () => {
    const w = await startWorker(writeSleepBridge(scratch.path));
    const slow = w.call("test_sleep", { seconds: 3 }, 500);
    await expect(slow).rejects.toBeInstanceOf(RCallTimeoutError);
    await expect(slow).rejects.toThrow("R call 'test_sleep' timed out after 500 ms");
  }, R_TEST_TIMEOUT_MS);

  it("rejects pending calls and stops R when killed", async () => {
    const w = await startWorker(writeSleepBridge(scratch.path));
    const pending = expect(w.call("test_sleep", { seconds: 10 })).rejects.toThrow("Worker killed");
    await w.kill();
    await pending;
    expect(w.isRunning).toBe(false);
  }, R_TEST_TIMEOUT_MS);

  it("fails start() with a clear message when R cannot be spawned", async () => {
    const w = new RWorker({ rPath: "/nonexistent/Rscript" });
    await expect(w.start()).rejects.toThrow("Failed to spawn R process '/nonexistent/Rscript'");
  });
});
