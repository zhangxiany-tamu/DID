import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  AUDIT_ESTIMATORS,
  BACON_FORBIDDEN_TYPES,
  TWFE_BANDS,
  baconForbiddenPct,
  classifyTwfe,
  scoreCsBenchmark,
  scoreDesign,
  scoreEstimators,
  scoreHonest,
  scorePower,
  scoreTwfeSeverity,
  summarizeAudit,
} from "./audit-results.mjs";
import { AUDIT_SETTINGS, EXAMPLE_BENCHMARKS } from "./did-examples-lib.mjs";
import { writeSyntheticExamples } from "./fixtures/did-examples-synthetic.mjs";

// ## Contents
// - [Estimator coverage](#estimator-coverage)
// - [CS benchmark](#cs-benchmark)
// - [Design, TWFE, power and HonestDiD scoring](#design-twfe-power-and-honestdid-scoring)
// - [Audit outcome and process status](#audit-outcome-and-process-status)
// - [Fallback driver regression](#fallback-driver-regression)

const allAttempts = () => AUDIT_ESTIMATORS.map((estimator) => ({ estimator, ok: true, att: 0.07 }));
const passingAudit = () => ({
  rows: [{ name: "fixture", cells: { estimate: { status: "PASS" }, power: { status: "PASS" } } }],
  datasetNames: ["fixture"],
  cellNames: ["estimate", "power"],
});

// ## Estimator coverage

test("all five estimators must have finite ATT values", () => {
  assert.equal(scoreEstimators("fixture", allAttempts()).status, "PASS");
  const attempts = allAttempts();
  attempts[0] = { estimator: "cs", ok: false, error: "API mismatch" };
  attempts[1] = { estimator: "sa", ok: false, error: "API mismatch" };
  const result = scoreEstimators("fixture", attempts);
  assert.equal(result.passed, 3);
  assert.equal(result.status, "FAIL");
  assert.equal(result.estimators.cs.status, "FAIL");
});

test("a successful RPC with missing or nonfinite ATT cannot count as coverage", () => {
  for (const att of [undefined, null, NaN, Infinity, "0.07"]) {
    const attempts = allAttempts();
    attempts[0].att = att;
    assert.equal(scoreEstimators("fixture", attempts).status, "FAIL");
  }
});

test("the bank SA exception comes from the benchmark table and cannot exempt another estimator or dataset", () => {
  const attempts = allAttempts();
  attempts[1] = { estimator: "sa", ok: false, error: "rank deficient" };
  const bank = scoreEstimators("bank-deregulation", attempts);
  assert.equal(bank.status, "PASS");
  assert.equal(bank.passed, 4);
  assert.equal(bank.estimators.sa.status, "EXPECTED_FAILURE");
  assert.match(bank.estimators.sa.detail, /only never-treated unit is Iowa/);
  assert.doesNotMatch(bank.estimators.sa.detail, /no never-treated/);
  assert.equal(scoreEstimators("medicaid-insurance", attempts).status, "FAIL");
  assert.equal(scoreEstimators("bank-deregulation", attempts, {}).status, "FAIL");
  attempts[2] = { estimator: "bjs", ok: false };
  assert.equal(scoreEstimators("bank-deregulation", attempts).status, "FAIL");
});

test("bank exception does not hide an unexecuted, duplicate, or nonfinite successful SA attempt", () => {
  const withoutSa = allAttempts().filter((a) => a.estimator !== "sa");
  assert.equal(scoreEstimators("bank-deregulation", withoutSa).status, "FAIL");
  assert.equal(scoreEstimators("fixture", [...allAttempts(), allAttempts()[0]]).status, "FAIL");
  const attempts = allAttempts();
  attempts[1].att = NaN;
  assert.equal(scoreEstimators("bank-deregulation", attempts).status, "FAIL");
});

// ## CS benchmark

test("missing CS cannot skip the benchmark even when no numeric range is specified", () => {
  for (const att of [undefined, null, NaN, Infinity]) {
    assert.equal(scoreCsBenchmark({ att }).status, "FAIL");
  }
  assert.equal(scoreCsBenchmark({ att: 0.07 }).status, "PASS");
});

test("CS range and confidence interval expectations stay enforceable", () => {
  assert.equal(scoreCsBenchmark({ att: 0.07, range: [0.04, 0.1] }).status, "PASS");
  assert.equal(scoreCsBenchmark({ att: 0.2, range: [0.04, 0.1] }).status, "FAIL");
  assert.equal(scoreCsBenchmark({ att: 0.07, ci: [0.01, 0.13], coversZero: false }).status, "PASS");
  assert.equal(scoreCsBenchmark({ att: 0.07, ci: [-0.01, 0.15], coversZero: false }).status, "FAIL");
  assert.equal(scoreCsBenchmark({ att: 0.07, ci: [undefined, undefined], coversZero: false }).status, "FAIL");
  assert.equal(scoreCsBenchmark({ att: 0.07, ci: [0.1, -0.1], coversZero: true }).status, "FAIL");
});

// ## Design, TWFE, power and HonestDiD scoring

test("design scoring checks staggered timing, route and the declared never-treated group", () => {
  const bank = EXAMPLE_BENCHMARKS["bank-deregulation"];
  assert.equal(scoreDesign({ timing: "STAGGERED", route: "STAGGERED", neverTreated: 1 }, bank).status, "PASS");
  assert.equal(scoreDesign({ timing: "STAGGERED", neverTreated: 1 }, bank).status, "PASS");
  assert.equal(scoreDesign({ timing: "STAGGERED", neverTreated: 0 }, bank).status, "FAIL");
  assert.equal(scoreDesign({ timing: "CANONICAL", neverTreated: 1 }, bank).status, "FAIL");
  assert.equal(scoreDesign({ timing: "STAGGERED", route: "CANONICAL", neverTreated: 1 }, bank).status, "FAIL");
  assert.equal(scoreDesign({ timing: "STAGGERED", neverTreated: undefined }, bank).status, "FAIL");
});

test("TWFE classification mirrors the MCP: worst of Bacon and all three weight measures", () => {
  const clean = { sum_minus: 0, nr_plus: 160, nr_minus: 0, beta: 0.07, sensibility: 0.21 };
  assert.equal(classifyTwfe({ baconPct: 5.8, weights: clean }).overall, "MINIMAL");
  assert.equal(classifyTwfe({ baconPct: 56.7, weights: clean }).overall, "SEVERE");
  assert.equal(classifyTwfe({ baconPct: 5, weights: { ...clean, sum_minus: -0.02 } }).weights, "MILD");
  assert.equal(classifyTwfe({ baconPct: 5, weights: { ...clean, sum_minus: -0.2 } }).overall, "SEVERE");
  assert.equal(classifyTwfe({ baconPct: 5, weights: { ...clean, nr_minus: 60 } }).weights, "MODERATE");
  assert.equal(classifyTwfe({ baconPct: 5, weights: { ...clean, sensibility: 0.05 } }).weights, "MODERATE");
  assert.equal(classifyTwfe({ baconPct: 5, weights: { ...clean, sensibility: 0.03 } }).weights, "SEVERE");
  assert.equal(classifyTwfe({ baconPct: 25, weights: null }).overall, "MILD");
  assert.equal(classifyTwfe({ weights: null }).overall, "UNKNOWN");
  assert.equal(classifyTwfe({ baconPct: 10, weights: { sum_minus: null } }).overall, "MINIMAL");
  assert.equal(baconForbiddenPct({ "Treated vs Untreated": 0.7, "Later vs Earlier Treated": 0.2,
    "Later vs Always Treated": 0.1 }), 30.000000000000004);
  assert.ok(Number.isNaN(baconForbiddenPct({})));
  assert.equal(scoreTwfeSeverity("MILD", ["MINIMAL", "MILD"]).status, "PASS");
  assert.equal(scoreTwfeSeverity("SEVERE", ["MINIMAL", "MILD"]).status, "FAIL");
});

test("TWFE bands and forbidden comparison types match mcp/r/step2_twfe.R", () => {
  const source = readFileSync(fileURLToPath(new URL("../mcp/r/step2_twfe.R", import.meta.url)), "utf8");
  const rVector = (name) => {
    const match = source.match(new RegExp(`^${name} <- c\\(([^)]*)\\)`, "m"));
    assert.ok(match, `${name} not found in mcp/r/step2_twfe.R; update scripts/audit-results.mjs to match`);
    return match[1];
  };
  const bands = (name) => Object.fromEntries(rVector(name).split(",")
    .map((pair) => pair.split("=").map((s) => s.trim())).map(([k, v]) => [k, Number(v)]));
  assert.deepEqual(bands("BACON_PCT_BANDS"), { ...TWFE_BANDS.baconForbiddenPct });
  assert.deepEqual(bands("NEG_WEIGHT_SUM_BANDS"), { ...TWFE_BANDS.negativeWeightSum });
  assert.deepEqual(bands("NEG_CELL_SHARE_BANDS"), { ...TWFE_BANDS.negativeCellSharePct });
  assert.deepEqual(bands("SENSITIVITY_RATIO_BANDS"), { ...TWFE_BANDS.sensitivityRatio });
  assert.deepEqual(JSON.parse(`[${rVector("BACON_FORBIDDEN_TYPES")}]`), [...BACON_FORBIDDEN_TYPES]);
});

test("HonestDiD breakdown bisection steps match mcp/r/step5_sensitivity.R", () => {
  const source = readFileSync(fileURLToPath(new URL("../mcp/r/step5_sensitivity.R", import.meta.url)), "utf8");
  const steps = Number(source.match(/^BREAKDOWN_BISECTION_STEPS <- (\d+)L?/m)?.[1]);
  assert.equal(steps, AUDIT_SETTINGS.honestBisectionSteps);
});

test("power scoring needs every target power and at least one finite positive slope", () => {
  const slopes = [{ target_power: 0.5, slope: 0.01 }, { target_power: 0.8, slope: 0.02 }];
  assert.equal(scorePower(slopes).status, "PASS");
  assert.equal(scorePower([{ target_power: 0.5, slope: null }, { target_power: 0.8, slope: 0.02 }]).status, "PASS");
  assert.equal(scorePower([slopes[0]]).status, "FAIL");
  assert.equal(scorePower([{ target_power: 0.5, slope: null }, { target_power: 0.8, slope: null }]).status, "FAIL");
  assert.equal(scorePower(undefined).status, "FAIL");
});

test("HonestDiD scoring enforces the breakdown, censoring and post-average target contract", () => {
  const grid = AUDIT_SETTINGS.honestMbarGrid;
  const robust = grid.map((Mbar) => ({ Mbar, lb: 0.01 - Mbar / 10, ub: 0.1 + Mbar / 10 }));
  const ok = { robust, breakdown_M: 0.05, breakdown_censored: false, significant_original: true,
    target: "post_average", target_label: "average of post-period effects e=0..5", l_vec: Array(6).fill(1 / 6) };
  assert.equal(scoreHonest(ok).status, "PASS");
  assert.equal(scoreHonest(ok, { breakdownInGrid: true }).status, "PASS");
  const censored = { ...ok, breakdown_M: Math.max(...grid), breakdown_censored: true };
  assert.equal(scoreHonest(censored).status, "PASS");
  assert.equal(scoreHonest(censored, { breakdownInGrid: true }).status, "FAIL");
  assert.equal(scoreHonest({ ...ok, breakdown_censored: true }).status, "FAIL");
  assert.equal(scoreHonest({ ...ok, significant_original: false, breakdown_M: 0 }).status, "PASS");
  assert.equal(scoreHonest({ ...ok, significant_original: false }).status, "FAIL");
  assert.equal(scoreHonest({ ...ok, breakdown_M: null }).status, "FAIL");
  assert.equal(scoreHonest({ ...ok, breakdown_M: 99 }).status, "FAIL");
  assert.equal(scoreHonest({ ...ok, target: "first_post" }).status, "FAIL");
  assert.equal(scoreHonest({ ...ok, l_vec: [1, 0, 0, 0, 0, 0] }).status, "FAIL");
  assert.equal(scoreHonest({ ...ok, robust: [] }).status, "FAIL");
  assert.equal(scoreHonest({ ...ok, robust: [{ Mbar: 0, lb: 0.2, ub: 0.1 }] }).status, "FAIL");
  assert.equal(scoreHonest({ ...ok, significant_original: undefined }).status, "FAIL");
});

// ## Audit outcome and process status

test("failed, pending, unknown, missing and duplicate cells/datasets fail the audit", () => {
  assert.equal(summarizeAudit(passingAudit()).status, "PASS");
  for (const status of ["FAIL", "PENDING", "unexpected", undefined]) {
    const input = passingAudit();
    input.rows[0].cells.estimate.status = status;
    assert.equal(summarizeAudit(input).status, "FAIL");
  }
  const missingCell = passingAudit();
  delete missingCell.rows[0].cells.estimate;
  assert.equal(summarizeAudit(missingCell).status, "FAIL");
  const missingDataset = passingAudit();
  missingDataset.rows = [];
  assert.equal(summarizeAudit(missingDataset).status, "FAIL");
  const duplicate = passingAudit();
  duplicate.rows.push(duplicate.rows[0]);
  assert.equal(summarizeAudit(duplicate).status, "FAIL");
});

test("N/A requires explicit opt-in and failed R execution defeats passing cells", () => {
  const input = passingAudit();
  input.rows[0].cells.estimate.status = "N/A";
  assert.equal(summarizeAudit(input).status, "FAIL");
  assert.equal(summarizeAudit({ ...input, allowNa: true }).status, "PASS");
  for (const error of ["Rscript not found", "Rscript exited 1", "Rscript timed out", "R output missing"]) {
    const result = summarizeAudit({ ...passingAudit(), executionErrors: [error] });
    assert.equal(result.status, "FAIL");
    assert.equal(result.failures[0].kind, "execution");
  }
});

test("audit outcome produces an actual nonzero child exit after output is written", () => {
  const moduleUrl = new URL("./audit-results.mjs", import.meta.url).href;
  const failing = passingAudit();
  failing.rows[0].cells.estimate.status = "FAIL";
  for (const [input, expected] of [[passingAudit(), 0], [failing, 1],
    [{ ...passingAudit(), executionErrors: ["R failed after partial output"] }, 1]]) {
    const script = `import { summarizeAudit, auditExitCode } from ${JSON.stringify(moduleUrl)};
      const outcome = summarizeAudit(JSON.parse(process.argv[1]));
      console.log(JSON.stringify(outcome));
      process.exitCode = auditExitCode(outcome);`;
    const proc = spawnSync(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(input)], { encoding: "utf8" });
    assert.equal(proc.status, expected, proc.stderr);
    assert.equal(JSON.parse(proc.stdout).status, expected === 0 ? "PASS" : "FAIL");
  }
});

// ## Fallback driver regression

// Stands in for Rscript: `fake-r --vanilla <script> <config> <output>`.
const FAKE_R = `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const [, , vanilla, script, configPath, output] = process.argv;
const mode = process.env.DID_TEST_R_MODE;
const configs = JSON.parse(readFileSync(configPath, 'utf8')).datasets;
appendFileSync(process.env.DID_TEST_R_LOG, JSON.stringify({ vanilla, script, names: configs.map((c) => c.name) }) + '\\n');
if (mode === 'missing-output') process.exit(0);
if (mode === 'malformed-output') { writeFileSync(output, '{'); process.exit(0); }
if (mode === 'crash-teacher' && configs[0].name === 'teacher-bargaining') process.exit(9);
const NUMBERS = {
  'medicaid-insurance': [0.07, 0.03, 0.11, 5], 'medicaid-mortality': [1.2, -0.4, 2.8, 5],
  'teacher-bargaining': [0.01, -0.05, 0.07, 20], 'divorce-laws': [-0.04, -0.3, 0.2, 20],
  'sentencing-laws': [-0.15, -0.3, 0.0, 15], 'bank-deregulation': [0.01, -0.02, 0.04, 55],
};
const block = (value) => ({ ok: true, value, warnings: [] });
const results = Object.fromEntries(configs.map((cfg) => {
  const [att, lo, hi, bacon] = NUMBERS[cfg.name];
  const grid = cfg.settings.mbar_grid;
  return [cfg.name, {
    step1: { cohorts: block({ timing: 'STAGGERED', n_never_units: 1 }), panelview: block({ plot_ok: true }) },
    step2: { bacon: block({ forbidden_pct: bacon }),
      weights: block({ sum_plus: 1, sum_minus: 0, nr_plus: 50, nr_minus: 0, beta: 0.1, sensibility: 0.5 }) },
    step3: Object.fromEntries(['cs', 'sa', 'bjs', 'did2s', 'staggered'].map((est) => [est,
      mode === 'failed-cell' && est === 'cs' ? { ok: false, error: 'broken API' } :
        block({ att, se: 0.01, ci_lower: lo, ci_upper: hi })])),
    step4: block({ slopes: cfg.settings.power_targets.map((p) => ({ target_power: p, slope: p / 10 })) }),
    step5: block({ robust: grid.map((Mbar) => ({ Mbar, lb: 0.02 - Mbar, ub: 0.1 + Mbar })), breakdown_M: 0,
      breakdown_censored: false, significant_original: true, target: cfg.settings.honest_target,
      l_vec: [0.2, 0.2, 0.2, 0.2, 0.2] }),
  }];
}));
writeFileSync(output, JSON.stringify({ results }));
process.exitCode = mode === 'failed-r' ? 7 : 0;
`;

function runFallbackDriver(fixture, mode) {
  const output = join(fixture, `out-${mode}`);
  const log = join(fixture, `r-${mode}.jsonl`);
  const driver = fileURLToPath(new URL("../skill/scripts/audit-skill-recipes.mjs", import.meta.url));
  const proc = spawnSync(process.execPath, [driver, "--examples-dir", join(fixture, "examples")], {
    encoding: "utf8",
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${dirname(process.execPath)}:${process.env.PATH || ""}`,
      DID_EXAMPLES_DIR: join(fixture, "nowhere"),
      DID_SKILL_VALIDATION_OUTPUT_DIR: output,
      DID_TEST_R_MODE: mode,
      DID_TEST_R_LOG: log,
      R_PATH: mode === "missing-r" ? join(fixture, "not-an-executable") : join(fixture, "fake-r.mjs"),
    },
  });
  const reports = readdirSync(output);
  const report = JSON.parse(readFileSync(join(output, reports.find((n) => n.endsWith(".json"))), "utf8"));
  const invocations = mode === "missing-r" ? [] :
    readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  rmSync(report.tmp_dir, { recursive: true, force: true });
  return { proc, report, reports, invocations };
}

test("fallback driver: one Rscript per dataset, shared scoring, reports for every failure mode", () => {
  const fixture = mkdtempSync(join(tmpdir(), "did audit gates "));
  writeSyntheticExamples(join(fixture, "examples"));
  writeFileSync(join(fixture, "fake-r.mjs"), FAKE_R);
  chmodSync(join(fixture, "fake-r.mjs"), 0o755);
  try {
    const expectations = {
      "pass": (r) => {
        assert.equal(r.report.outcome.counts.PASS, 30);
        assert.equal(r.invocations.length, 6);
        assert.ok(r.invocations.every((i) => i.vanilla === "--vanilla" && i.names.length === 1));
        assert.match(r.invocations[0].script, /skill\/scripts\/audit-skill-recipes\.R$/);
      },
      "failed-cell": (r) => assert.equal(r.report.scored["medicaid-insurance"].s3.coverage.estimators.cs.status, "FAIL"),
      "failed-r": (r) => {
        assert.equal(r.report.outcome.counts.PASS, 30);
        assert.ok(r.report.outcome.failures.some((f) => f.kind === "execution" && /status 7/.test(f.detail)));
      },
      "crash-teacher": (r) => {
        assert.equal(r.report.status, "complete");
        assert.equal(r.report.outcome.counts.PASS, 25);
        assert.match(r.report.scored["teacher-bargaining"].s1.detail, /no recipe output/);
        assert.equal(r.report.scored["bank-deregulation"].s5.status, "PASS");
      },
      "missing-r": (r) => {
        assert.equal(r.report.status, "aborted");
        assert.match(r.report.fatal_error, /Rscript not found/);
      },
      "missing-output": (r) => assert.ok(r.report.execution_errors.every((e) => /wrote no output/.test(e))),
      "malformed-output": (r) => assert.ok(r.report.execution_errors.some((e) => /cannot parse R output/.test(e))),
    };
    for (const [mode, check] of Object.entries(expectations)) {
      const result = runFallbackDriver(fixture, mode);
      assert.equal(result.proc.status, mode === "pass" ? 0 : 1, `${mode}: ${result.proc.stderr}`);
      assert.ok(result.reports.some((name) => name.endsWith(".md")), mode);
      assert.equal(result.report.outcome.status, mode === "pass" ? "PASS" : "FAIL", mode);
      check(result);
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("fallback driver fails early with the expected file list when the data are missing", () => {
  const driver = fileURLToPath(new URL("../skill/scripts/audit-skill-recipes.mjs", import.meta.url));
  const fixture = mkdtempSync(join(tmpdir(), "did-audit-nodata-"));
  try {
    const proc = spawnSync(process.execPath, [driver, "--examples-dir", fixture, "--output-dir", join(fixture, "out")],
      { encoding: "utf8", timeout: 10_000 });
    assert.equal(proc.status, 1);
    assert.match(proc.stderr, /medicaid-insurance\/ehec_data\.csv/);
    const report = readdirSync(join(fixture, "out")).find((n) => n.endsWith(".json"));
    assert.equal(JSON.parse(readFileSync(join(fixture, "out", report), "utf8")).status, "aborted");
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
