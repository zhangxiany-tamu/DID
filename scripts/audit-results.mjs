// Shared, offline scoring for the MCP and skill-fallback validation audits.
// Expectations come from the one benchmark table in did-examples-lib.mjs.
//
// ## Contents
// - [Estimator coverage](#estimator-coverage)
// - [CS benchmark](#cs-benchmark)
// - [Design profile](#design-profile)
// - [TWFE severity](#twfe-severity)
// - [Power and HonestDiD](#power-and-honestdid)
// - [Audit outcome](#audit-outcome)

import { AUDIT_SETTINGS, EXAMPLE_BENCHMARKS, TWFE_SEVERITY_LEVELS } from "./did-examples-lib.mjs";

const pass = (detail) => ({ status: "PASS", detail });
const fail = (detail) => ({ status: "FAIL", detail });
const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);
const FLOAT_TOLERANCE = 1e-8;

// ## Estimator coverage

export const AUDIT_ESTIMATORS = AUDIT_SETTINGS.estimators;

function allowedFailuresFor(dataset) {
  return EXAMPLE_BENCHMARKS[dataset]?.allowedEstimatorFailures ?? {};
}

function scoreAttempt(matches, allowedReason) {
  const a = matches[0];
  if (matches.length !== 1) return { status: "FAIL", att: null, detail: "missing or duplicate attempt" };
  const att = isFiniteNumber(a.att) ? a.att : null;
  if (a.ok === true && att !== null) return { status: "PASS", att, detail: "finite ATT" };
  // Only a failed attempt can be excused; a "successful" nonfinite ATT never is.
  if (a.ok === false && allowedReason) {
    return { status: "EXPECTED_FAILURE", att, detail: `allowed failure: ${allowedReason}` };
  }
  const detail = a.ok === true ? "ATT is missing or nonfinite" : a.error || "estimation failed";
  return { status: "FAIL", att, detail };
}

export function scoreEstimators(dataset, attempts, allowedFailures = allowedFailuresFor(dataset)) {
  const estimators = Object.fromEntries(AUDIT_ESTIMATORS.map((estimator) => [estimator,
    scoreAttempt(attempts.filter((a) => a.estimator === estimator), allowedFailures[estimator])]));
  const values = Object.values(estimators);
  return {
    status: values.some((e) => e.status === "FAIL") ? "FAIL" : "PASS",
    passed: values.filter((e) => e.status === "PASS").length,
    expectedFailures: values.filter((e) => e.status === "EXPECTED_FAILURE").length,
    total: AUDIT_ESTIMATORS.length,
    estimators,
  };
}

// ## CS benchmark

export function scoreCsBenchmark({ att, range = null, ci = null, coversZero = null }) {
  if (!isFiniteNumber(att)) return fail("CS ATT is missing or nonfinite");
  if (range !== null && !(att >= range[0] && att <= range[1])) {
    return fail(`CS ATT ${att} is outside ${JSON.stringify(range)}`);
  }
  if (coversZero !== null) {
    if (!Array.isArray(ci) || ci.length !== 2 || !ci.every(isFiniteNumber) || ci[0] > ci[1]) {
      return fail("CS confidence interval is missing or invalid");
    }
    if ((ci[0] <= 0 && ci[1] >= 0) !== coversZero) {
      return fail(`CS confidence interval covers_zero must be ${coversZero}`);
    }
  }
  return pass(range === null ? "finite CS ATT" : "CS ATT is within benchmark range");
}

// ## Design profile

export function scoreDesign({ timing, route = null, neverTreated }, bench) {
  const problems = [
    timing !== "STAGGERED" && `expected STAGGERED timing, got ${timing}`,
    route !== null && route !== "STAGGERED" && `expected STAGGERED route, got ${route}`,
    !Number.isInteger(neverTreated) && `never-treated unit count missing (${neverTreated})`,
    Number.isInteger(neverTreated) && (neverTreated > 0) !== bench.hasNeverTreated &&
      `has_never_treated expected ${bench.hasNeverTreated}, found ${neverTreated} never-treated unit(s)`,
  ].filter(Boolean);
  const detail = `timing=${timing}${route === null ? "" : `, route=${route}`}, never_treated=${neverTreated}`;
  return problems.length === 0 ? pass(detail) : fail(`${detail} — ${problems.join("; ")}`);
}

// ## TWFE severity

// Bands mirror mcp/r/step2_twfe.R; a test fails if the two drift apart.
// Bacon: % weight on comparisons that use already-treated units as controls.
// TwoWayFEWeights: |sum of negative weights|, % of treated cells with a
// negative weight, and sigma_fe/|beta| (lower is worse).
export const BACON_FORBIDDEN_TYPES = Object.freeze(["Later vs Earlier Treated", "Later vs Always Treated"]);
export const TWFE_BANDS = Object.freeze({
  baconForbiddenPct: Object.freeze({ MILD: 10, MODERATE: 25, SEVERE: 50 }),
  negativeWeightSum: Object.freeze({ MILD: 0.01, MODERATE: 0.05, SEVERE: 0.15 }),
  negativeCellSharePct: Object.freeze({ MILD: 10, MODERATE: 25, SEVERE: 50 }),
  sensitivityRatio: Object.freeze({ SEVERE: 0.5, MODERATE: 1, MILD: 2 }),
});

export function bandAbove(value, bands) {
  if (!isFiniteNumber(value)) return "UNKNOWN";
  return ["SEVERE", "MODERATE", "MILD"].find((level) => value > bands[level]) ?? "MINIMAL";
}

export function bandBelow(value, bands) {
  if (!isFiniteNumber(value)) return "UNKNOWN";
  return ["SEVERE", "MODERATE", "MILD"].find((level) => value < bands[level]) ?? "MINIMAL";
}

export function worstSeverity(levels) {
  const ranks = levels.map((level) => TWFE_SEVERITY_LEVELS.indexOf(level)).filter((rank) => rank >= 0);
  return ranks.length === 0 ? "UNKNOWN" : TWFE_SEVERITY_LEVELS[Math.max(...ranks)];
}

export function baconForbiddenPct(weightsByType) {
  if (!weightsByType || Object.keys(weightsByType).length === 0) return NaN;
  return 100 * BACON_FORBIDDEN_TYPES.reduce((sum, type) => sum + (Number(weightsByType[type]) || 0), 0);
}

// `weights` holds raw twowayfeweights fields: sum_minus, nr_plus, nr_minus, beta,
// sensibility. Missing or nonfinite inputs give NaN measures (band UNKNOWN).
export function twfeWeightMeasures(weights) {
  const value = (key) => (isFiniteNumber(weights?.[key]) ? weights[key] : NaN);
  const cells = value("nr_plus") + value("nr_minus");
  const beta = value("beta");
  return {
    negativeWeightSum: Math.abs(value("sum_minus")),
    negativeCellSharePct: cells > 0 ? (100 * value("nr_minus")) / cells : NaN,
    sensitivityRatio: beta !== 0 ? value("sensibility") / Math.abs(beta) : NaN,
  };
}

export function classifyTwfe({ baconPct = NaN, weights = null }) {
  const measures = twfeWeightMeasures(weights);
  const bacon = bandAbove(baconPct, TWFE_BANDS.baconForbiddenPct);
  const weightLevel = weights === null ? "UNKNOWN" : worstSeverity([
    bandAbove(measures.negativeWeightSum, TWFE_BANDS.negativeWeightSum),
    bandAbove(measures.negativeCellSharePct, TWFE_BANDS.negativeCellSharePct),
    bandBelow(measures.sensitivityRatio, TWFE_BANDS.sensitivityRatio),
  ]);
  return { bacon, weights: weightLevel, overall: worstSeverity([bacon, weightLevel]), measures };
}

export function scoreTwfeSeverity(severity, expected) {
  const detail = `severity=${severity}, expected ${expected.join("/")}`;
  return expected.includes(severity) ? pass(detail) : fail(detail);
}

// ## Power and HonestDiD

export function scorePower(slopes, targets = AUDIT_SETTINGS.powerTargets) {
  const rows = Array.isArray(slopes) ? slopes : [];
  const missing = targets.filter((t) => !rows.some((r) => Math.abs(r.target_power - t) < FLOAT_TOLERANCE));
  const finite = rows.filter((r) => isFiniteNumber(r.slope) && r.slope > 0);
  const detail = `${finite.length}/${rows.length} finite slopes (` +
    rows.map((r) => `${r.target_power}:${isFiniteNumber(r.slope) ? r.slope.toFixed(4) : "NA"}`).join(", ") + ")";
  if (missing.length > 0) return fail(`${detail}; missing target power(s) ${missing.join(", ")}`);
  return finite.length >= 1 ? pass(detail) : fail(`${detail}; no finite positive slope`);
}

function honestProblems(result, { grid, target, breakdownInGrid }) {
  const rows = Array.isArray(result?.robust) ? result.robust : [];
  const finiteRows = rows.filter((r) => isFiniteNumber(r.lb) && isFiniteNumber(r.ub));
  const bd = result?.breakdown_M;
  const lVec = Array.isArray(result?.l_vec) ? result.l_vec : [];
  const lSum = lVec.reduce((s, x) => s + x, 0);
  const maxM = grid.length > 0 ? Math.max(...grid) : NaN;
  return [
    finiteRows.length === 0 && "no finite robust confidence interval",
    finiteRows.some((r) => r.lb > r.ub) && "a robust confidence interval has lb > ub",
    !(isFiniteNumber(bd) && bd >= 0) && `breakdown_M must be a finite number >= 0 (got ${bd})`,
    typeof result?.significant_original !== "boolean" && "significant_original missing",
    typeof result?.breakdown_censored !== "boolean" && "breakdown_censored missing",
    result?.significant_original === false && bd !== 0 && "breakdown_M must be 0 when the original CI covers 0",
    result?.breakdown_censored === true && result?.significant_original !== true &&
      "a censored breakdown requires a significant original CI",
    result?.breakdown_censored === true && isFiniteNumber(bd) && Math.abs(bd - maxM) > FLOAT_TOLERANCE &&
      `a censored breakdown must equal the largest tested M (${maxM})`,
    isFiniteNumber(bd) && bd > maxM + FLOAT_TOLERANCE && `breakdown_M ${bd} exceeds the tested grid`,
    result?.target !== target && `target must be ${target} (got ${result?.target})`,
    (lVec.length === 0 || Math.abs(lSum - 1) > 1e-6 || lVec.some((x) => Math.abs(x - lVec[0]) > 1e-9)) &&
      "l_vec must weight post periods equally and sum to 1",
    breakdownInGrid && result?.breakdown_censored === true &&
      `robust CI must cover 0 within M <= ${maxM} for this dataset`,
  ].filter(Boolean);
}

export function scoreHonest(result, { grid = AUDIT_SETTINGS.honestMbarGrid,
  target = AUDIT_SETTINGS.honestTarget, breakdownInGrid = false } = {}) {
  const problems = honestProblems(result, { grid, target, breakdownInGrid });
  const detail = `robust_rows=${result?.robust?.length ?? 0}, breakdown_M=${result?.breakdown_M}, ` +
    `censored=${result?.breakdown_censored}, significant_original=${result?.significant_original}, ` +
    `target=${result?.target}`;
  return problems.length === 0 ? pass(detail) : fail(`${detail} — ${problems.join("; ")}`);
}

// ## Audit outcome

export function summarizeAudit({ rows, datasetNames, cellNames, executionErrors = [], allowNa = false }) {
  const failures = executionErrors.map((detail) => ({ kind: "execution", detail }));
  const counts = { PASS: 0, FAIL: 0, "N/A": 0, PENDING: 0, MISSING: 0, UNKNOWN: 0 };
  if (datasetNames.length === 0 || cellNames.length === 0) {
    failures.push({ kind: "coverage", detail: "expected datasets and cells must be nonempty" });
  }
  for (const row of rows) {
    if (!datasetNames.includes(row.name)) {
      failures.push({ kind: "coverage", dataset: row.name, detail: "unexpected dataset" });
    }
  }
  for (const dataset of datasetNames) {
    const matching = rows.filter((r) => r.name === dataset);
    if (matching.length !== 1) {
      failures.push({ kind: "coverage", dataset, detail: "missing or duplicate dataset" });
    }
    for (const cell of cellNames) {
      const result = matching.length === 1 ? matching[0].cells?.[cell] : undefined;
      const status = result === undefined ? "MISSING" :
        Object.hasOwn(counts, result?.status) ? result.status : "UNKNOWN";
      counts[status] += 1;
      if (status !== "PASS" && !(allowNa && status === "N/A")) {
        failures.push({ kind: "cell", dataset, cell, status, detail: result?.detail || status });
      }
    }
  }
  return { status: failures.length === 0 ? "PASS" : "FAIL", counts, failures };
}

export function auditExitCode(outcome) {
  return outcome.status === "PASS" ? 0 : 1;
}
