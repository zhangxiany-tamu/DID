// ============================================================================
// Test support: an in-memory stand-in for WorkerPool (no R)
// ============================================================================
// Answers every call with a scripted RpcResponse and, like the real pool,
// registers the handles that response created before resolving.

import { vi } from "vitest";
import {
  type SessionStore,
  registerCreatedHandles,
  registerHandle,
  reserveHandleId,
} from "../engine/session.js";
import type { CallOptions, PoolResponse, PoolStatus, RCaller } from "../engine/workerPool.js";
import type { HandleType, RpcMethod, RpcResponse } from "../types.js";

export const FAKE_WORKER_ID = "w_fake";

type Responder = (method: RpcMethod, params: Record<string, unknown>) => RpcResponse;

export type FakePool = RCaller & {
  readonly call: ReturnType<
    typeof vi.fn<(method: RpcMethod, params: Record<string, unknown>, options?: CallOptions) => Promise<PoolResponse>>
  >;
};

export function fakePool(store: SessionStore, respond: Responder | RpcResponse = { id: 1, result: {} }): FakePool {
  const responder: Responder = typeof respond === "function" ? respond : () => respond;
  const status: PoolStatus = {
    activeWorkerId: FAKE_WORKER_ID,
    activeCallCount: 0,
    activePid: null,
    standbyReady: true,
    standbyPid: null,
    queuedCalls: 0,
    outputDir: "/tmp/did-mcp/outputs/fake",
  };
  return {
    call: vi.fn(async (method: RpcMethod, params: Record<string, unknown>, options: CallOptions = {}) => {
      const response = responder(method, params);
      registerCreatedHandles(store, response, FAKE_WORKER_ID, options.createdBy ?? method);
      return { ...response, workerId: FAKE_WORKER_ID };
    }),
    getStatus: () => status,
  };
}

/** A response that creates one handle with the given id/type/class. */
export function createdResponse(id: string, type: HandleType, rClass: string, result: object = {}): RpcResponse {
  return {
    id: 1,
    result: { handle: id, ...result },
    objectsCreated: [{ id, type, rClass, summary: `${type} ${id}`, sizeBytes: 100 }],
  };
}

export const TEST_PANEL_SCHEMA = {
  id_var: "unit",
  time_var: "year",
  treat_timing_var: "gname",
  outcome_var: "y",
} as const;

/** Registers a handle directly in the store (no R) and returns its id. */
export function seedHandle(
  store: SessionStore,
  type: HandleType,
  rClass: string,
  schema?: Readonly<Record<string, string>>,
): string {
  const id = reserveHandleId(store, type);
  registerHandle(store, { id, type, rClass, summary: `seeded ${type}`, sizeBytes: 10, schema }, "w_seed", "test");
  return id;
}

export function seedPanel(store: SessionStore, extras: Readonly<Record<string, string>> = {}): string {
  return seedHandle(store, "panel", "data.frame", { ...TEST_PANEL_SCHEMA, ...extras });
}
