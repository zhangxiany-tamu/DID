// ============================================================================
// missingRPackages: which packages R cannot load, and the switch that turns a
// missing package into a failure instead of a skip (set in CI's R job)
// ============================================================================

import { describe, expect, it } from "vitest";
import { R_TEST_TIMEOUT_MS, SKIP_R_TESTS, missingRPackages } from "./rHarness.js";

// Every R test needs jsonlite; no package has this name.
const ABSENT = "didMcpNoSuchPackage";

describe.skipIf(SKIP_R_TESTS)("missingRPackages", () => {
  it("names the packages R cannot load and none that it can", () => {
    expect(missingRPackages(["jsonlite", ABSENT], { required: false })).toEqual([ABSENT]);
  }, R_TEST_TIMEOUT_MS);

  it("fails instead of returning a missing package when packages are required", () => {
    expect(() => missingRPackages([ABSENT], { required: true })).toThrow(ABSENT);
    expect(missingRPackages(["jsonlite"], { required: true })).toEqual([]);
  }, R_TEST_TIMEOUT_MS);
});
