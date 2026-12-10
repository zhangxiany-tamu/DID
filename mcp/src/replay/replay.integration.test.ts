// ============================================================================
// Replay export with real R: a did::mpdta analysis rerun by `Rscript analysis.R`
// ============================================================================
// Runs the session through the server's tools (recorder included), exports the
// replay, then reruns it in a fresh R process that knows nothing about Node.

import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordCalls } from "../engine/callRecorder.js";
import { createSessionStore } from "../engine/session.js";
import { WorkerPool } from "../engine/workerPool.js";
import { R_PATH, SKIP_R_TESTS, type ScratchDir, missingRPackages, scratchDir } from "../test-support/rHarness.js";
import { DID_TOOLS } from "../tools/index.js";
import { createToolRegistry } from "../tools/registry.js";

const run = promisify(execFile);
const REPLAY_TIMEOUT_MS = 300_000;
const TOLERANCE = 1e-8;
const registry = createToolRegistry(DID_TOOLS, {});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

type Session = {
  readonly call: (name: string, args: unknown) => Promise<Json>;
  readonly stop: () => Promise<void>;
};

async function startSession(id: string): Promise<Session> {
  const store = createSessionStore(`s_replay_${id}`);
  const pool = new WorkerPool(store, { rPath: R_PATH });
  await pool.start();
  const recording = recordCalls(store, pool);
  return {
    call: async (name, args) => {
      const result = await registry.call(name, args, { store, pool: recording });
      const body = JSON.parse(result.content[0].text) as Json;
      if (result.isError) throw new Error(`${name} failed: ${JSON.stringify(body)}`);
      return body;
    },
    stop: () => pool.stop(),
  };
}

async function writeMpdta(path: string): Promise<void> {
  await run(R_PATH, ["-e", `utils::write.csv(did::mpdta, ${JSON.stringify(path)}, row.names = FALSE)`]);
}

/** The replay in a fresh R process, started from another working directory. */
async function rerun(bundle: string, cwd: string, env: Record<string, string> = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("DID_MCP_")));
  try {
    const { stdout, stderr } = await run(R_PATH, [join(bundle, "analysis.R")], {
      cwd, env: { ...clean, ...env }, timeout: REPLAY_TIMEOUT_MS, maxBuffer: 50 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, "utf-8")) as Json;
}

/** Largest relative difference between two parsed JSON values with the same shape. */
function maxRelativeDifference(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") {
    return a === b ? 0 : Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b));
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return Infinity;
    return Math.max(0, ...a.map((item, i) => maxRelativeDifference(item, b[i])));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = Object.keys(a as object);
    return Math.max(0, ...keys.map((key) => maxRelativeDifference((a as Json)[key], (b as Json)[key])));
  }
  return 0;
}

// The session estimates with did, runs the power analysis with pretrends and
// bounds with HonestDiD. CI's Node jobs install only jsonlite, so the suite
// skips there and says why; it runs wherever these packages are installed.
// CI's R job runs it with DID_MCP_REQUIRE_R_PACKAGES=1, where a missing
// package fails the suite instead.
const MISSING_PACKAGES = missingRPackages(["did", "HonestDiD", "pretrends"]);
const SUITE_NAME = MISSING_PACKAGES.length === 0
  ? "did_export_replay with real R"
  : `did_export_replay with real R (skipped: R cannot load ${MISSING_PACKAGES.join(", ")})`;

describe.skipIf(SKIP_R_TESTS || MISSING_PACKAGES.length > 0)(SUITE_NAME, () => {
  let scratch: ScratchDir;
  let csv: string;

  beforeAll(async () => {
    scratch = scratchDir("replay");
    csv = join(scratch.path, "mpdta.csv");
    await writeMpdta(csv);
  }, 60_000);
  afterAll(() => scratch.remove());

  it("reruns a CS + event study + power + HonestDiD analysis from analysis.R and matches", async () => {
    const session = await startSession("mpdta");
    const bundle = join(scratch.path, "replay-mpdta");
    let original: Record<string, Json>;
    try {
      const panel = await session.call("did_load_panel", {
        path: csv, id_var: "countyreal", time_var: "year", treat_timing_var: "first.treat", outcome_var: "lemp",
      });
      const estimate = await session.call("did_estimate", { panel_id: panel.handle, estimator: "cs", bstrap: true, seed: 123 });
      const eventStudy = await session.call("did_extract_event_study", { estimate_id: estimate.handle });
      const power = await session.call("did_power_analysis", { event_study_id: eventStudy.handle });
      const honest = await session.call("did_honest_sensitivity", { event_study_id: eventStudy.handle, Mbarvec: [0, 1] });
      original = { estimate, eventStudy, power, honest };
      const exported = await session.call("did_export_replay", { dir: bundle });
      expect(exported.steps).toBe(5);
    } finally {
      await session.stop();
    }

    for (const file of listFiles(bundle)) {
      const text = readFileSync(file, "utf-8");
      for (const local of [scratch.path, homedir()]) expect(text, `${file} names ${local}`).not.toContain(local);
    }

    mkdirSync(join(bundle, "data"));
    copyFileSync(csv, join(bundle, "data", "mpdta.csv"));
    const outcome = await rerun(bundle, scratch.path);
    expect(outcome.stdout, outcome.stderr).toContain("REPLAY MATCH: all 5 steps");
    expect(outcome.code).toBe(0);
    expect(outcome.stdout).not.toContain("MISMATCH");

    const results = (name: string) => readJson(join(bundle, "results", name));
    const rerunEstimate = results("step_002_estimate.json");
    const rerunEventStudy = results("step_003_extract_event_study.json");
    const rerunHonest = results("step_005_honest_sensitivity.json");
    expect(maxRelativeDifference(original.estimate.overall.att, rerunEstimate.overall.att)).toBeLessThan(TOLERANCE);
    expect(maxRelativeDifference(original.estimate.overall.se, rerunEstimate.overall.se)).toBeLessThan(TOLERANCE);
    expect(maxRelativeDifference(original.estimate.event_study, rerunEstimate.event_study)).toBeLessThan(TOLERANCE);
    expect(maxRelativeDifference(original.eventStudy.sigma, rerunEventStudy.sigma)).toBeLessThan(TOLERANCE);
    expect(maxRelativeDifference(original.eventStudy.betahat, rerunEventStudy.betahat)).toBeLessThan(TOLERANCE);
    expect(rerunHonest.breakdown_M).toBeCloseTo(original.honest.breakdown_M, 8);
    expect(maxRelativeDifference(original.honest.robust, rerunHonest.robust)).toBeLessThan(TOLERANCE);
    expect(maxRelativeDifference(original.power.detectable_slopes, results("step_004_power_analysis.json").detectable_slopes)).toBeLessThan(TOLERANCE);
    // The bootstrap SEs are not trivially zero: the comparison above has teeth.
    expect(original.estimate.overall.se).toBeGreaterThan(0);
  }, REPLAY_TIMEOUT_MS);

  describe("failure reporting", () => {
    let bundle: string;

    beforeAll(async () => {
      const session = await startSession("small");
      bundle = join(scratch.path, "replay-small");
      try {
        const panel = await session.call("did_load_panel", {
          path: csv, id_var: "countyreal", time_var: "year", treat_timing_var: "first.treat", outcome_var: "lemp",
        });
        await session.call("did_check_panel", { panel_id: panel.handle });
        await session.call("did_export_replay", { dir: bundle });
      } finally {
        await session.stop();
      }
      mkdirSync(join(bundle, "data"));
      copyFileSync(csv, join(bundle, "data", "mpdta.csv"));
    }, 120_000);

    it("reads inputs from DID_REPLAY_DATA_DIR and matches", async () => {
      const dataDir = join(scratch.path, "elsewhere");
      mkdirSync(dataDir);
      copyFileSync(csv, join(dataDir, "mpdta.csv"));
      const moved = join(bundle, "data");
      writeFileSync(join(moved, "mpdta.csv"), "corrupt");
      const outcome = await rerun(bundle, scratch.path, { DID_REPLAY_DATA_DIR: dataDir });
      expect(outcome.stdout, outcome.stderr).toContain("REPLAY MATCH: all 2 steps");
      copyFileSync(csv, join(moved, "mpdta.csv"));
    }, REPLAY_TIMEOUT_MS);

    it("stops before running when an input file differs, unless the checksum check is switched off", async () => {
      const original = readFileSync(join(bundle, "data", "mpdta.csv"));
      writeFileSync(join(bundle, "data", "mpdta.csv"), original.toString("utf-8").replace("\n", "\nX,"));
      const stopped = await rerun(bundle, scratch.path);
      expect(stopped.code).not.toBe(0);
      expect(stopped.stderr).toContain("SHA-256 mismatch");
      expect(stopped.stdout).not.toContain("REPLAY");
      writeFileSync(join(bundle, "data", "mpdta.csv"), original);
    }, REPLAY_TIMEOUT_MS);

    it("reports a mismatch and exits with status 1 when a result differs from expected/", async () => {
      const expectedFile = join(bundle, "expected", "step_001_load_panel.json");
      const expected = readJson(expectedFile);
      writeFileSync(expectedFile, JSON.stringify({ ...expected, n_obs: expected.n_obs + 1 }));
      const outcome = await rerun(bundle, scratch.path);
      expect(outcome.code).toBe(1);
      expect(outcome.stdout).toContain("REPLAY MISMATCH: 1 of 2 steps");
      expect(outcome.stdout).toContain("n_obs");
      writeFileSync(expectedFile, JSON.stringify(expected));
    }, REPLAY_TIMEOUT_MS);

    it("reports a string that differs from expected/", async () => {
      const expectedFile = join(bundle, "expected", "step_001_load_panel.json");
      const expected = readJson(expectedFile);
      writeFileSync(expectedFile, JSON.stringify({ ...expected, handle: "panel_9" }));
      const outcome = await rerun(bundle, scratch.path);
      expect(outcome.code).toBe(1);
      expect(outcome.stdout).toContain("result$handle: 'panel_9' vs 'panel_1'");
      writeFileSync(expectedFile, JSON.stringify(expected));
    }, REPLAY_TIMEOUT_MS);
  });
});
