// ============================================================================
// did-mcp — R Worker Subprocess Manager
// ============================================================================
// Spawns one R bridge.R process and speaks NDJSON over stdin/stdout. Each
// call's timer starts when the request is written to the worker. Detects
// crashes and interactive-prompt stalls; keeps only the tail of stderr.

import { spawn, type ChildProcess } from "node:child_process";
import { dirname } from "node:path";
import type { RpcResponse } from "../types.js";
import { NdjsonCodec, encodeNdjson } from "./protocol.js";
import { defaultBridgeScript } from "./bridgePath.js";

export const STDERR_BUFFER_MAX_CHARS = 64 * 1024;
export const STARTUP_TIMEOUT_MS = 15_000;
export const GRACEFUL_STOP_MS = 5_000;
export const DEFAULT_CALL_TIMEOUT_MS = 120_000;
const STDERR_EXCERPT_CHARS = 500;
const READY_SENTINEL_ID = 0;
// graphics + grDevices on top of the base set: panelView (did_plot_rollout)
// calls base-graphics title() and fails if graphics is not attached.
const R_DEFAULT_PACKAGES = "base,stats,utils,methods,graphics,grDevices";

const STALL_PATTERNS = [
  /\(y\/n\)/i,
  /\[y\/n\]/i,
  /Continue\?/i,
  /Update all\/some\/none\?/i,
  /Selection:/i,
  /Enter an item from the menu/i,
];

export class RCallTimeoutError extends Error {
  readonly method: string;
  readonly timeoutMs: number;

  constructor(method: string, timeoutMs: number) {
    super(`R call '${method}' timed out after ${timeoutMs} ms`);
    this.name = "RCallTimeoutError";
    this.method = method;
    this.timeoutMs = timeoutMs;
  }
}

/** Appends `chunk` and keeps only the last `max` characters. */
export function appendCapped(buffer: string, chunk: string, max = STDERR_BUFFER_MAX_CHARS): string {
  const next = buffer + chunk;
  return next.length > max ? next.slice(next.length - max) : next;
}

type PendingRequest = {
  readonly method: string;
  readonly timeoutMs: number;
  readonly resolve: (response: RpcResponse) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
};

export type RWorkerConfig = {
  readonly rPath: string;
  /** Default budget for call() when no per-call timeout is given. */
  readonly timeoutMs: number;
  /** Script to run instead of bridge.R (tests wrap bridge.R this way). */
  readonly bridgeScript?: string;
  /** Extra environment variables for the R process. */
  readonly env?: Readonly<Record<string, string>>;
  readonly onCrash?: (error: Error) => void;
  readonly onStall?: (lastOutput: string) => void;
};

const DEFAULT_CONFIG: RWorkerConfig = {
  rPath: "Rscript",
  timeoutMs: DEFAULT_CALL_TIMEOUT_MS,
};

function withEntry<K, V>(map: ReadonlyMap<K, V>, key: K, value: V): ReadonlyMap<K, V> {
  return new Map([...map, [key, value]]);
}

function withoutEntry<K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> {
  return new Map([...map].filter(([k]) => k !== key));
}

export class RWorker {
  private proc: ChildProcess | null = null;
  private codec: NdjsonCodec | null = null;
  private requestId = 0;
  private pending: ReadonlyMap<number, PendingRequest> = new Map();
  private readonly config: RWorkerConfig;
  private stderrTail = "";
  private started = false;
  private stopping = false;

  constructor(config: Partial<RWorkerConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  get isRunning(): boolean {
    const proc = this.proc;
    return proc !== null && this.started && proc.exitCode === null && proc.signalCode === null;
  }

  get pid(): number | null {
    return this.proc?.pid ?? null;
  }

  /** The last STDERR_BUFFER_MAX_CHARS characters the worker wrote to stderr. */
  get stderr(): string {
    return this.stderrTail;
  }

  async start(): Promise<void> {
    if (this.proc) throw new Error("Worker already started");
    // bridge.R's directory, also when a test wrapper script is run instead.
    const bridgeScript = defaultBridgeScript();
    const proc = spawn(this.config.rPath, ["--vanilla", this.config.bridgeScript ?? bridgeScript], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        R_DEFAULT_PACKAGES,
        DID_MCP_BRIDGE_DIR: dirname(bridgeScript),
        ...this.config.env,
      },
    });
    this.proc = proc;

    return new Promise<void>((resolveStart, rejectStart) => {
      const startupTimer = setTimeout(
        () => failStart(new Error(`R bridge did not emit its ready sentinel within ${STARTUP_TIMEOUT_MS} ms. stderr: ${this.stderrExcerpt()}`)),
        STARTUP_TIMEOUT_MS,
      );
      const failStart = (error: Error): void => {
        clearTimeout(startupTimer);
        if (this.started) return;
        this.resetState();
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
        rejectStart(error);
      };
      const onReady = (sentinel: RpcResponse): void => {
        if (sentinel.error) {
          failStart(new Error(`R bridge failed to start: ${sentinel.error.message}`));
          return;
        }
        clearTimeout(startupTimer);
        this.started = true;
        resolveStart();
      };

      this.codec = new NdjsonCodec(
        (response) => (response.id === READY_SENTINEL_ID ? onReady(response) : this.settle(response)),
        (error) => console.error(`[RWorker] NDJSON parse error: ${error.message}`),
      );
      this.attachStreams(proc);

      // After stop()/kill() or a crash this.proc no longer points at `proc`;
      // its late events are then ignored.
      proc.on("error", (err) => {
        if (this.proc !== proc) return;
        if (!this.started) failStart(new Error(`Failed to spawn R process '${this.config.rPath}': ${err.message}`));
        else if (!this.stopping) this.handleCrash(err);
      });
      proc.on("exit", (code, signal) => {
        if (this.proc !== proc) return;
        const detail = `code=${code}, signal=${signal}. stderr: ${this.stderrExcerpt()}`;
        if (!this.started) failStart(new Error(`R process exited during startup: ${detail}`));
        else if (!this.stopping) this.handleCrash(new Error(`R process exited unexpectedly: ${detail}`));
      });
    });
  }

  /** Sends one request; its timer starts now, when it is written to R. */
  call(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number = this.config.timeoutMs,
  ): Promise<RpcResponse> {
    const proc = this.proc;
    if (!proc || !this.isRunning) return Promise.reject(new Error("Worker not started"));
    const id = ++this.requestId;
    return new Promise<RpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => this.expire(id), timeoutMs);
      this.pending = withEntry(this.pending, id, { method, timeoutMs, resolve, reject, timer });
      proc.stdin!.write(encodeNdjson({ id, method, params }));
    });
  }

  /** Graceful stop: close stdin, SIGKILL if R has not exited after GRACEFUL_STOP_MS. */
  stop(): Promise<void> {
    return this.terminate(false);
  }

  /** Immediate SIGKILL, for a worker that is stuck computing. */
  kill(): Promise<void> {
    return this.terminate(true);
  }

  private terminate(force: boolean): Promise<void> {
    const proc = this.proc;
    if (!proc) return Promise.resolve();
    this.stopping = true;
    this.rejectAll(new Error(force ? "Worker killed" : "Worker stopped"));
    this.resetState();
    if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();

    return new Promise<void>((resolve) => {
      const escalate = force ? null : setTimeout(() => proc.kill("SIGKILL"), GRACEFUL_STOP_MS);
      proc.once("exit", () => {
        if (escalate) clearTimeout(escalate);
        resolve();
      });
      if (force) proc.kill("SIGKILL");
      else proc.stdin?.end();
    });
  }

  private attachStreams(proc: ChildProcess): void {
    proc.stdout!.setEncoding("utf-8");
    proc.stdout!.on("data", (chunk: string) => this.codec?.feed(chunk));

    proc.stderr!.setEncoding("utf-8");
    proc.stderr!.on("data", (chunk: string) => {
      this.stderrTail = appendCapped(this.stderrTail, chunk);
      if (STALL_PATTERNS.some((pattern) => pattern.test(chunk))) this.config.onStall?.(chunk);
    });

    // Without a listener, EPIPE from a dead worker would crash the server.
    proc.stdin!.on("error", (err) => {
      console.error(`[RWorker] write to R stdin failed: ${err.message}`);
    });
  }

  private settle(response: RpcResponse): void {
    const entry = this.pending.get(response.id);
    if (!entry) {
      console.error(`[RWorker] dropping response for unknown or expired request ${response.id}`);
      return;
    }
    clearTimeout(entry.timer);
    this.pending = withoutEntry(this.pending, response.id);
    entry.resolve(response);
  }

  private expire(id: number): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending = withoutEntry(this.pending, id);
    entry.reject(new RCallTimeoutError(entry.method, entry.timeoutMs));
  }

  private rejectAll(error: Error): void {
    const entries = [...this.pending.values()];
    this.pending = new Map();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  private resetState(): void {
    this.proc = null;
    this.codec?.reset();
    this.codec = null;
    this.started = false;
  }

  private handleCrash(error: Error): void {
    this.rejectAll(new Error(`R worker crashed: ${error.message}`));
    this.resetState();
    this.config.onCrash?.(error);
  }

  private stderrExcerpt(): string {
    return this.stderrTail.slice(-STDERR_EXCERPT_CHARS);
  }
}
