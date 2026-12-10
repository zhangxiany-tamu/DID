// ============================================================================
// did-mcp — R Worker Pool
// ============================================================================
// One active + one standby R worker. Calls wait in a FIFO queue and are sent
// to the active worker one at a time, so a call's timer (started by RWorker
// when the request is written) covers only its own R time. The active worker
// is replaced (standby promoted, persisted handles restored, new standby
// spawned in the background) when a call times out, when it crashes, and at
// planned recycle points. R writes every stored object through to the
// session directory (object_store.R), so a replacement restores every handle
// the session still tracks. Handles created by a call are registered before
// the next queued call starts, so a recycle never misses them.

import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DEFAULT_TOOL_TIMEOUT_MS, MINUTE_MS, RESTORE_TIMEOUT_MS } from "../config.js";
import type { RpcMethod, RpcResponse } from "../types.js";
import { RCallTimeoutError, RWorker } from "./RWorker.js";
import {
  type SessionStore,
  getEphemeralHandleIds,
  getSerializableHandleIds,
  markHandlesLost,
  registerCreatedHandles,
  updateHandlesWorkerId,
} from "./session.js";

export const SESSION_DIR_ENV = "DID_MCP_SESSION_DIR";
/** Plots and reports; outlives workers and the pool (see did_output_dir in R). */
export const OUTPUT_DIR_ENV = "DID_MCP_OUTPUT_DIR";
const STALL_EXCERPT_CHARS = 200;

export type WorkerPoolConfig = {
  readonly rPath: string;
  readonly recycleAfterCalls: number;
  readonly recycleAfterMinutes: number;
  readonly defaultTimeoutMs: number;
  readonly restoreTimeoutMs: number;
  /** Script to run instead of bridge.R (test harness seam). */
  readonly bridgeScript?: string;
};

export const DEFAULT_POOL_CONFIG: WorkerPoolConfig = {
  rPath: "Rscript",
  recycleAfterCalls: 100,
  recycleAfterMinutes: 60,
  defaultTimeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
  restoreTimeoutMs: RESTORE_TIMEOUT_MS,
};

export type CallOptions = {
  readonly timeoutMs?: number;
  /** Recorded as `createdBy` on handles this call creates. */
  readonly createdBy?: string;
};

/** An R response plus the worker that produced it. */
export type PoolResponse = RpcResponse & { readonly workerId: string };

export type PoolStatus = {
  readonly activeWorkerId: string | null;
  readonly activeCallCount: number;
  readonly activePid: number | null;
  readonly standbyReady: boolean;
  readonly standbyPid: number | null;
  readonly queuedCalls: number;
  readonly outputDir: string;
};

/** The part of the pool that tools use. */
export type RCaller = {
  call(method: RpcMethod, params: Record<string, unknown>, options?: CallOptions): Promise<PoolResponse>;
  getStatus(): PoolStatus;
};

type ManagedWorker = {
  readonly id: string;
  readonly worker: RWorker;
  readonly callCount: number;
  readonly startedAt: number;
};

type QueuedCall = {
  readonly method: RpcMethod;
  readonly params: Record<string, unknown>;
  readonly timeoutMs: number;
  readonly createdBy: string;
  readonly resolve: (response: PoolResponse) => void;
  readonly reject: (error: Error) => void;
};

type ReplaceReason = "planned recycle" | "timeout" | "crash";

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export class WorkerPool implements RCaller {
  private active: ManagedWorker | null = null;
  private standby: ManagedWorker | null = null;
  private standbySpawn: Promise<void> | null = null;
  private queue: readonly QueuedCall[] = [];
  private draining = false;
  private stopping = false;
  private readonly config: WorkerPoolConfig;
  private readonly sessionDir: string;
  private readonly outputDir: string;

  constructor(
    private readonly store: SessionStore,
    config: Partial<WorkerPoolConfig> = {},
  ) {
    this.config = { ...DEFAULT_POOL_CONFIG, ...config };
    const sessionId = store.getState().sessionId;
    this.sessionDir = join(tmpdir(), "did-mcp", sessionId);
    this.outputDir = join(tmpdir(), "did-mcp", "outputs", sessionId);
  }

  get activeWorkerId(): string | null {
    return this.active?.id ?? null;
  }

  get sessionDirPath(): string {
    return this.sessionDir;
  }

  async start(): Promise<void> {
    mkdirSync(this.sessionDir, { recursive: true });
    const spawned = await Promise.allSettled([this.spawnWorker(), this.spawnWorker()]);
    const workers = spawned.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    const failure = spawned.find((s): s is PromiseRejectedResult => s.status === "rejected");
    if (failure) {
      await Promise.all(workers.map((w) => w.worker.stop()));
      throw asError(failure.reason);
    }
    [this.active, this.standby] = workers;
  }

  call(
    method: RpcMethod,
    params: Record<string, unknown>,
    options: CallOptions = {},
  ): Promise<PoolResponse> {
    if (this.stopping) return Promise.reject(new Error("Worker pool is stopped"));
    return new Promise<PoolResponse>((resolve, reject) => {
      const job: QueuedCall = {
        method,
        params,
        timeoutMs: options.timeoutMs ?? this.config.defaultTimeoutMs,
        createdBy: options.createdBy ?? method,
        resolve,
        reject,
      };
      this.queue = [...this.queue, job];
      void this.drain();
    });
  }

  getStatus(): PoolStatus {
    return {
      activeWorkerId: this.active?.id ?? null,
      activeCallCount: this.active?.callCount ?? 0,
      activePid: this.active?.worker.pid ?? null,
      standbyReady: this.standby?.worker.isRunning ?? false,
      standbyPid: this.standby?.worker.pid ?? null,
      queuedCalls: this.queue.length,
      outputDir: this.outputDir,
    };
  }

  /**
   * Rejects queued calls, stops every worker and deletes the session's
   * snapshots. Plots and reports in the output directory are kept.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    const queued = this.queue;
    this.queue = [];
    for (const job of queued) job.reject(new Error("Worker pool stopped"));
    if (this.standbySpawn) await this.standbySpawn;
    const workers = [this.active, this.standby].filter((w): w is ManagedWorker => w !== null);
    this.active = null;
    this.standby = null;
    await Promise.all(workers.map((w) => w.worker.stop()));
    try {
      rmSync(this.sessionDir, { recursive: true, force: true });
    } catch (error) {
      console.error(`[WorkerPool] could not remove ${this.sessionDir}: ${asError(error).message}`);
    }
  }

  // ---- Queue ---------------------------------------------------------------

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const [job, ...rest] = this.queue;
        this.queue = rest;
        await this.run(job);
      }
    } finally {
      this.draining = false;
    }
  }

  private async run(job: QueuedCall): Promise<void> {
    if (this.stopping) {
      job.reject(new Error("Worker pool stopped"));
      return;
    }
    let target: ManagedWorker;
    try {
      target = await this.readyWorker();
    } catch (error) {
      job.reject(asError(error));
      return;
    }
    this.active = { ...target, callCount: target.callCount + 1 };
    try {
      const response = await target.worker.call(job.method, job.params, job.timeoutMs);
      registerCreatedHandles(this.store, response, target.id, job.createdBy);
      job.resolve({ ...response, workerId: target.id });
    } catch (error) {
      job.reject(asError(error));
      await this.recoverAfterFailure(target, asError(error));
    }
  }

  // ---- Worker lifecycle ----------------------------------------------------

  private async readyWorker(): Promise<ManagedWorker> {
    const current = this.active;
    if (!current || !current.worker.isRunning) return this.replaceActive("crash");
    if (this.recycleDue(current)) return this.replaceActive("planned recycle");
    return current;
  }

  private recycleDue(w: ManagedWorker): boolean {
    const uptimeMs = Date.now() - w.startedAt;
    return (
      w.callCount >= this.config.recycleAfterCalls ||
      uptimeMs >= this.config.recycleAfterMinutes * MINUTE_MS
    );
  }

  private async recoverAfterFailure(failed: ManagedWorker, error: Error): Promise<void> {
    if (this.stopping) return;
    const timedOut = error instanceof RCallTimeoutError;
    if (!timedOut && failed.worker.isRunning) return;
    try {
      await this.replaceActive(timedOut ? "timeout" : "crash");
    } catch (replaceError) {
      console.error(
        `[WorkerPool] could not replace worker ${failed.id} after ${timedOut ? "timeout" : "crash"}: ` +
          asError(replaceError).message,
      );
    }
  }

  // Stops the active worker (SIGKILL unless this is a planned recycle: a
  // timed-out worker is still computing), promotes the standby and restores
  // the session's handles into it.
  private async replaceActive(reason: ReplaceReason): Promise<ManagedWorker> {
    const old = this.active;
    this.active = null;
    if (old) await (reason === "planned recycle" ? old.worker.stop() : old.worker.kill());
    const next = await this.promote(await this.takeStandby());
    if (this.stopping) {
      await next.worker.stop();
      throw new Error("Worker pool stopped");
    }
    this.active = next;
    console.error(`[WorkerPool] ${reason}: worker ${old?.id ?? "(none)"} replaced by ${next.id}`);
    this.spawnStandbyInBackground();
    return next;
  }

  private async takeStandby(): Promise<ManagedWorker> {
    if (this.standbySpawn) await this.standbySpawn;
    const standby = this.standby;
    this.standby = null;
    if (standby?.worker.isRunning) return standby;
    if (standby) await standby.worker.kill();
    return this.spawnWorker();
  }

  // Restores serializable handles into `candidate`; everything it cannot
  // restore (and every ephemeral handle) is dropped from the session.
  private async promote(candidate: ManagedWorker): Promise<ManagedWorker> {
    const expected = getSerializableHandleIds(this.store);
    const ephemeral = getEphemeralHandleIds(this.store);
    const restored = await this.restoreHandles(candidate, expected);
    const lost = [...expected.filter((id) => !restored.has(id)), ...ephemeral];
    if (lost.length > 0) {
      markHandlesLost(this.store, lost);
      console.error(`[WorkerPool] ${lost.length} handle(s) not restored and dropped: ${lost.join(", ")}`);
    }
    const healthy = candidate.worker.isRunning ? candidate : await this.spawnWorker();
    updateHandlesWorkerId(this.store, healthy.id);
    return healthy;
  }

  private async restoreHandles(
    target: ManagedWorker,
    ids: readonly string[],
  ): Promise<ReadonlySet<string>> {
    try {
      // Called even with no ids: R also prunes snapshots nobody tracks.
      const response = await target.worker.call(
        "restore",
        { handles: ids },
        this.config.restoreTimeoutMs,
      );
      if (response.error) throw new Error(response.error.message);
      const restored = (response.result as { restored?: string[] } | undefined)?.restored;
      return new Set(restored ?? []);
    } catch (error) {
      console.error(`[WorkerPool] restore on ${target.id} failed: ${asError(error).message}`);
      if (error instanceof RCallTimeoutError) await target.worker.kill();
      return new Set();
    }
  }

  private spawnStandbyInBackground(): void {
    if (this.stopping || this.standby || this.standbySpawn) return;
    this.standbySpawn = this.spawnWorker()
      .then((worker) => {
        this.standby = worker;
      })
      .catch((error) => {
        // Stopping the pool aborts a spawn on purpose; anything else is logged.
        if (!this.stopping) console.error(`[WorkerPool] standby spawn failed: ${asError(error).message}`);
      })
      .finally(() => {
        this.standbySpawn = null;
      });
  }

  private async spawnWorker(): Promise<ManagedWorker> {
    const id = "w_" + randomBytes(4).toString("hex");
    const worker = new RWorker({
      rPath: this.config.rPath,
      timeoutMs: this.config.defaultTimeoutMs,
      bridgeScript: this.config.bridgeScript,
      env: { [SESSION_DIR_ENV]: this.sessionDir, [OUTPUT_DIR_ENV]: this.outputDir },
      onCrash: (err) => {
        console.error(`[WorkerPool] Worker ${id} crashed: ${err.message}`);
      },
      onStall: (lastOutput) => {
        // Interactive prompt (y/n, menu) on stderr: the call will hit its
        // timeout; this log says which worker is stuck and on what.
        const snippet = lastOutput.slice(-STALL_EXCERPT_CHARS).replace(/\s+/g, " ");
        console.error(`[WorkerPool] Worker ${id} appears stalled (likely interactive prompt): ${snippet}`);
      },
    });
    await worker.start();
    if (this.stopping) {
      await worker.stop();
      throw new Error("Worker pool stopped");
    }
    return { id, worker, callCount: 0, startedAt: Date.now() };
  }
}
