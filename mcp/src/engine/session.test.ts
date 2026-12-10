// ============================================================================
// Unit tests for session handle bookkeeping.
// ============================================================================

import { describe, it, expect, vi } from "vitest";
import {
  createSessionStore,
  getSerializableHandleIds,
  getEphemeralHandleIds,
  markHandlesLost,
  registerCreatedHandles,
  registerHandle,
  reserveHandleId,
  updateHandlesWorkerId,
} from "./session.js";

describe("session handle store", () => {
  it("tracks serializable handles, drops lost handles, and retags workers", () => {
    const store = createSessionStore("s_test");
    const panelId = reserveHandleId(store, "panel");
    registerHandle(
      store,
      {
        id: panelId,
        type: "panel",
        rClass: "data.frame",
        summary: "panel",
        sizeBytes: 100,
      },
      "w_old",
      "seed",
    );
    const ephemeralId = reserveHandleId(store, "plot");
    registerHandle(
      store,
      {
        id: ephemeralId,
        type: "plot",
        rClass: "externalptr",
        summary: "ephemeral plot",
        sizeBytes: 10,
      },
      "w_old",
      "seed",
    );

    expect(getSerializableHandleIds(store)).toEqual([panelId]);

    updateHandlesWorkerId(store, "w_new");
    expect(store.getState().handles.get(panelId)?.workerId).toBe("w_new");
    expect(store.getState().handles.get(ephemeralId)?.workerId).toBe("w_new");

    markHandlesLost(store, [ephemeralId]);
    expect(store.getState().handles.has(panelId)).toBe(true);
    expect(store.getState().handles.has(ephemeralId)).toBe(false);
  });

  it("registers handles whose snapshot failed as ephemeral", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createSessionStore("s_test");
    const created = registerCreatedHandles(
      store,
      {
        id: 1,
        objectsCreated: [
          { id: "panel_1", type: "panel", rClass: "data.frame", summary: "ok", sizeBytes: 10 },
          { id: "estimate_1", type: "estimate", rClass: "MP", summary: "no snapshot", sizeBytes: 10 },
        ],
        persistFailed: ["estimate_1"],
      },
      "w_1",
      "did_estimate",
    );
    expect(created.map((h) => h.createdBy)).toEqual(["did_estimate", "did_estimate"]);
    expect(getSerializableHandleIds(store)).toEqual(["panel_1"]);
    expect(getEphemeralHandleIds(store)).toEqual(["estimate_1"]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("snapshot failed for estimate_1"));
    log.mockRestore();
  });
});
