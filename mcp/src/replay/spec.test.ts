// ============================================================================
// Replay spec helpers: seeds made explicit, path scrubbing, step file names
// ============================================================================

import { describe, expect, it } from "vitest";
import type { RecordedCall } from "../types.js";
import { readFileSync } from "node:fs";
import { buildReplaySteps, findSeedUsed, scrubPaths, stepFileName } from "./spec.js";

type ScrubCase = { readonly input: string; readonly folders?: readonly string[]; readonly expected: string };
const SCRUB_CASES: readonly ScrubCase[] = JSON.parse(
  readFileSync(new URL("./scrub-cases.json", import.meta.url), "utf-8"),
).cases;

function call(overrides: Partial<RecordedCall>): RecordedCall {
  return { seq: 1, tool: "did_estimate", method: "estimate", params: {}, handlesCreated: [], result: {}, inputs: [], ...overrides };
}

describe("findSeedUsed", () => {
  it("finds the seed in an estimate, a compare envelope or a power result", () => {
    expect(findSeedUsed({ metadata: { seed_used: 5 } })).toBe(5);
    expect(findSeedUsed({ envelopes: { cs: { metadata: { seed_used: 9 } } } })).toBe(9);
    expect(findSeedUsed({ seed_used: 20260101 })).toBe(20260101);
    expect(findSeedUsed({ metadata: {} })).toBeUndefined();
  });
});

describe("buildReplaySteps", () => {
  it("writes out the seed R used when the call carried none, for every random method", () => {
    const [estimate, power, drdid] = buildReplaySteps([
      call({ result: { metadata: { seed_used: 20260101 } } }),
      call({ seq: 2, tool: "did_power_analysis", method: "power_analysis", result: { seed_used: 20260101 } }),
      call({ seq: 3, tool: "did_drdid", method: "drdid", params: { boot: true }, result: { metadata: { seed_used: 20260101 } } }),
    ]);
    expect(estimate.params.seed).toBe(20260101);
    expect(estimate.seed_made_explicit).toBe(20260101);
    expect(power.params.seed).toBe(20260101);
    expect(drdid.params).toEqual({ boot: true, seed: 20260101 });
  });

  it("leaves a seed the caller gave, and non-random methods, untouched", () => {
    const [given, other] = buildReplaySteps([
      call({ params: { seed: 7 }, result: { metadata: { seed_used: 7 } } }),
      call({ seq: 2, method: "extract_event_study", params: { a: 1 }, result: { seed_used: 1 } }),
    ]);
    expect(given.params).toEqual({ seed: 7 });
    expect(given.seed_made_explicit).toBeUndefined();
    expect(other.params).toEqual({ a: 1 });
  });

  it("replaces input paths by base names and does not change the recorded params", () => {
    const params = { path: "/home/me/data/panel.csv", id_var: "u" };
    const [step] = buildReplaySteps([
      call({ method: "load_panel", params, inputs: [{ param: "path", path: "/home/me/data/panel.csv", sizeBytes: 1, sha256: "a" }] }),
    ]);
    expect(step.params).toEqual({ path: "panel.csv", id_var: "u" });
    expect(step.input_params).toEqual(["path"]);
    expect(params.path).toBe("/home/me/data/panel.csv");
  });
});

describe("scrubPaths", () => {
  it("agrees with the R runner on every shared case", () => {
    for (const { input, folders, expected } of SCRUB_CASES) {
      expect(scrubPaths(input, folders ?? []), input).toBe(expected);
    }
  });

  it("walks objects and arrays and leaves non-strings alone", () => {
    expect(scrubPaths({
      path: "/tmp/data/panel.csv",
      nested: [{ f: "/tmp/did-mcp/plots/event.png" }, 3, null, true],
    })).toEqual({ path: "panel.csv", nested: [{ f: "event.png" }, 3, null, true] });
  });

  it("recognises known local folders whole, including ones with spaces in their names", () => {
    const home = "/Users/me/My Drive";
    expect(scrubPaths({ p: `${home}/DID/data/panel.csv`, q: `read ${home}/DID/data ok` }, [home, "/Users/me"]))
      .toEqual({ p: "panel.csv", q: "read data ok" });
  });
});

describe("stepFileName", () => {
  it("pads the step number and names the method", () => {
    expect(stepFileName({ seq: 3, method: "estimate" })).toBe("step_003_estimate.json");
  });
});
