// ============================================================================
// installShutdownHandlers: one cleanup, then exit, whatever the trigger
// ============================================================================

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { installShutdownHandlers } from "./shutdown.js";

function harness(cleanup: () => Promise<void>, graceMs = 1000) {
  const stdin = new EventEmitter();
  const stdout = new EventEmitter();
  const signals = new EventEmitter();
  const exit = vi.fn<(code: number) => void>();
  const cleanupSpy = vi.fn(cleanup);
  const shutDown = installShutdownHandlers({ cleanup: cleanupSpy, stdin, stdout, signals, exit, graceMs });
  return { stdin, stdout, signals, exit, cleanup: cleanupSpy, shutDown };
}

describe("installShutdownHandlers", () => {
  it("cleans up once and exits 0 when stdin ends, however many triggers follow", async () => {
    const h = harness(async () => {});
    h.stdin.emit("end");
    h.stdin.emit("close");
    h.signals.emit("SIGTERM");
    await h.shutDown("again");
    expect(h.cleanup).toHaveBeenCalledOnce();
    expect(h.exit).toHaveBeenCalledOnce();
    expect(h.exit).toHaveBeenCalledWith(0);
  });

  it.each(["SIGINT", "SIGTERM"])("handles %s", async (signal) => {
    const h = harness(async () => {});
    h.signals.emit(signal);
    await h.shutDown("wait");
    expect(h.exit).toHaveBeenCalledWith(0);
  });

  it("exits 1 when stdout fails (client gone)", async () => {
    const h = harness(async () => {});
    h.stdout.emit("error", new Error("EPIPE"));
    await h.shutDown("wait");
    expect(h.exit).toHaveBeenCalledWith(1);
  });

  it("exits 1 and logs when cleanup fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = harness(async () => {
      throw new Error("R would not stop");
    });
    await h.shutDown("test");
    expect(h.exit).toHaveBeenCalledWith(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("R would not stop"));
    log.mockRestore();
  });

  it("exits 1 when cleanup hangs past the grace period", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = harness(() => new Promise<void>(() => {}), 500);
    void h.shutDown("stdin end");
    await vi.advanceTimersByTimeAsync(500);
    expect(h.exit).toHaveBeenCalledWith(1);
    log.mockRestore();
    vi.useRealTimers();
  });
});
