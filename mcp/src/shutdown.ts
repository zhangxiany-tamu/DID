// ============================================================================
// did-mcp — Shutdown on stdin end, stdout failure or signals
// ============================================================================
// An MCP client usually ends a stdio server by closing its stdin, not by
// signalling it. Without these handlers the R worker pipes kept the server
// (and both R workers) alive after the client left.

export const SHUTDOWN_GRACE_MS = 10_000;

type Emitter = {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
};

export type ShutdownOptions = {
  readonly cleanup: () => Promise<void>;
  readonly stdin?: Emitter;
  readonly stdout?: Emitter;
  readonly signals?: Emitter;
  readonly exit?: (code: number) => void;
  readonly graceMs?: number;
};

/**
 * Runs `cleanup` once, then exits, on the first of: stdin end/close, a
 * stdout error (client gone), SIGINT or SIGTERM. If cleanup hangs longer
 * than `graceMs` the process exits with status 1 anyway. Returns the
 * shutdown trigger so callers can invoke it directly.
 */
export function installShutdownHandlers(
  options: ShutdownOptions,
): (reason: string, code?: number) => Promise<void> {
  const {
    cleanup,
    stdin = process.stdin,
    stdout = process.stdout,
    signals = process,
    exit = (code: number) => process.exit(code),
    graceMs = SHUTDOWN_GRACE_MS,
  } = options;
  let pending: Promise<void> | null = null;

  const shutDown = (reason: string, code = 0): Promise<void> => {
    if (pending) return pending;
    pending = (async () => {
      const deadline = setTimeout(() => {
        console.error(`[did-mcp] cleanup after ${reason} exceeded ${graceMs} ms; exiting`);
        exit(1);
      }, graceMs);
      deadline.unref?.();
      try {
        await cleanup();
        exit(code);
      } catch (error) {
        console.error(`[did-mcp] cleanup after ${reason} failed: ${(error as Error).message}`);
        exit(1);
      } finally {
        clearTimeout(deadline);
      }
    })();
    return pending;
  };

  stdin.once("end", () => void shutDown("stdin end"));
  stdin.once("close", () => void shutDown("stdin close"));
  stdout.on("error", (error) => void shutDown(`stdout error: ${(error as Error).message}`, 1));
  signals.once("SIGINT", () => void shutDown("SIGINT"));
  signals.once("SIGTERM", () => void shutDown("SIGTERM"));
  return shutDown;
}
