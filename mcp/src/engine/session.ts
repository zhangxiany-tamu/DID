// ============================================================================
// did-mcp — Session State Manager
// ============================================================================
// Immutable handle store. Each tool call that creates an object registers a
// handle; later tool calls reference it by ID (e.g. "panel_1", "estimate_1").

import {
  type SessionState,
  type ObjectHandle,
  type HandleType,
  type RuntimeType,
  type RpcObjectCreated,
  type RecordedCall,
  type RpcResponse,
  createSessionState,
  getPersistenceClass,
  createStore,
  nextHandleId,
  type Store,
} from "../types.js";

export type SessionStore = Store<SessionState>;

export function createSessionStore(sessionId: string): SessionStore {
  return createStore(createSessionState(sessionId));
}

/**
 * Mint the next handle id for a given type and atomically commit the counter
 * bump. Tools call this before dispatching to R so the id travels as part of
 * the RPC params; R echoes it back in `objectsCreated[].id`.
 */
export function reserveHandleId(
  store: SessionStore,
  type: HandleType,
): string {
  const { id, nextId } = nextHandleId(store.getState(), type);
  store.setState((prev) => ({ ...prev, nextId }));
  return id;
}

export function registerHandle(
  store: SessionStore,
  created: RpcObjectCreated,
  workerId: string,
  createdBy: string,
  persisted = true,
  runtime: RuntimeType = "r",
): ObjectHandle {
  const handle: ObjectHandle = {
    id: created.id,
    type: created.type,
    runtime,
    rClass: created.rClass,
    persistenceClass: getPersistenceClass(created.rClass, persisted),
    sessionId: store.getState().sessionId,
    workerId,
    createdBy,
    createdAt: Date.now(),
    sizeBytes: created.sizeBytes,
    summary: created.summary,
    schema: created.schema,
  };

  store.setState((prev) => ({
    ...prev,
    handles: new Map([...prev.handles, [handle.id, handle]]),
  }));

  return handle;
}

/**
 * Registers every object an R response created. Handles listed in
 * `persistFailed` are registered as ephemeral: they work until their worker
 * exits but cannot be restored afterwards.
 */
export function registerCreatedHandles(
  store: SessionStore,
  response: RpcResponse,
  workerId: string,
  createdBy: string,
): readonly ObjectHandle[] {
  const failed = new Set(response.persistFailed ?? []);
  if (failed.size > 0) {
    console.error(
      `[did-mcp] ${createdBy}: snapshot failed for ${[...failed].join(", ")}; ` +
        "these handles will not survive a worker restart.",
    );
  }
  return (response.objectsCreated ?? []).map((created) =>
    registerHandle(store, created, workerId, createdBy, !failed.has(created.id)),
  );
}

export function getHandle(
  store: SessionStore,
  id: string,
): ObjectHandle | undefined {
  return store.getState().handles.get(id);
}

export function dropHandle(store: SessionStore, id: string): boolean {
  if (!store.getState().handles.has(id)) return false;
  store.setState((prev) => ({
    ...prev,
    handles: new Map([...prev.handles].filter(([key]) => key !== id)),
  }));
  return true;
}

export function listHandles(store: SessionStore): ObjectHandle[] {
  return [...store.getState().handles.values()];
}

export function updateHandlesWorkerId(
  store: SessionStore,
  newWorkerId: string,
): void {
  store.setState((prev) => ({
    ...prev,
    handles: new Map(
      [...prev.handles].map(([id, h]) => [id, { ...h, workerId: newWorkerId }]),
    ),
  }));
}

function handleIdsWithPersistence(
  store: SessionStore,
  persistenceClass: ObjectHandle["persistenceClass"],
): string[] {
  return listHandles(store)
    .filter((h) => h.persistenceClass === persistenceClass)
    .map((h) => h.id);
}

export function getSerializableHandleIds(store: SessionStore): string[] {
  return handleIdsWithPersistence(store, "serializable");
}

export function getEphemeralHandleIds(store: SessionStore): string[] {
  return handleIdsWithPersistence(store, "ephemeral");
}

export function markHandlesLost(
  store: SessionStore,
  lostIds: readonly string[],
): void {
  const lost = new Set(lostIds);
  store.setState((prev) => ({
    ...prev,
    handles: new Map([...prev.handles].filter(([id]) => !lost.has(id))),
  }));
}

/** Appends a call to the replay log; `seq` is assigned here, in arrival order. */
export function appendRecordedCall(
  store: SessionStore,
  draft: Omit<RecordedCall, "seq">,
): RecordedCall {
  const recorded: RecordedCall = { ...draft, seq: store.getState().calls.length + 1 };
  store.setState((prev) => ({ ...prev, calls: [...prev.calls, recorded] }));
  return recorded;
}

export function getRecordedCalls(store: SessionStore): readonly RecordedCall[] {
  return store.getState().calls;
}
