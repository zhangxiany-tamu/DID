// Shared DID Examples data access and the one benchmark table used by every
// real-data audit (MCP matrix, validate:real, skill fallback recipes).
//
// ## Contents
// - [Location](#location)
// - [Datasets](#datasets)
// - [Shared audit settings](#shared-audit-settings)
// - [Benchmarks](#benchmarks)
// - [Data checks](#data-checks)
// - [Preparation](#preparation)

import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readCsvWithHeader, writeCsv } from "./csv-utils.mjs";
import { EXAMPLE_TRANSFORMS } from "./did-examples-prepare.mjs";

export { fmt, num, parseCsv, readCsv, writeCsv, csvEscape } from "./csv-utils.mjs";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

// ## Location

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Gitignored default; the data are not distributed with this repository.
export const DEFAULT_EXAMPLES_DIR = join(REPO_ROOT, "validation-data", "did-examples");
export const EXAMPLES_DIR_ENV = "DID_EXAMPLES_DIR";
export const EXAMPLES_DIR_FLAG = "--examples-dir";

// Precedence: --examples-dir, then DID_EXAMPLES_DIR, then the repo default.
export function resolveExamplesDir({ cliValue = null, env = process.env } = {}) {
  const chosen = cliValue || env[EXAMPLES_DIR_ENV] || null;
  return chosen ? resolve(chosen) : DEFAULT_EXAMPLES_DIR;
}

// ## Datasets

// `columns` are the source columns the preparation reads. `source` stays null
// because this repository does not record where the files were obtained.
export const EXAMPLE_DATASETS = deepFreeze([
  {
    name: "medicaid-insurance",
    title: "Medicaid Insurance Coverage",
    file: "medicaid-insurance/ehec_data.csv",
    columns: ["stfips", "year", "dins", "yexp2", "W"],
    source: null,
    panel: { id: "state_id", time: "year", gname: "yexp2_clean", treat: "treat_post", outcome: "dins" },
    drTreated: "dr_treated_2014",
    output: ["state_id", "stfips", "year", "dins", "yexp2_clean", "treat_post", "dr_treated_2014", "W"],
    note: "State-year panel; state identifiers mapped to numeric IDs, survey weights kept, absorbing post-expansion treatment derived from the first expansion year.",
  },
  {
    name: "medicaid-mortality",
    title: "Medicaid Mortality",
    file: "medicaid-mortality/county_mortality_data.csv",
    columns: ["stfips", "state", "year", "yaca", "crude_rate_20_64", "population_20_64"],
    source: null,
    panel: { id: "state_id", time: "year", gname: "first_treat", treat: "treat_post", outcome: "mortality_rate" },
    drTreated: "dr_treated_2014",
    output: ["state_id", "state", "year", "mortality_rate", "first_treat", "treat_post", "dr_treated_2014", "pop_weight"],
    note: "County mortality aggregated to a state-year panel of population-weighted rates; states 10, 11, 25, 36 and 50 excluded; 2014/2015/2016/2019 expansion cohorts kept, others never treated.",
  },
  {
    name: "teacher-bargaining",
    title: "Teacher Collective Bargaining",
    file: "teacher-bargaining/paglayan_dataset.csv",
    columns: ["State", "year", "lnppexpend", "YearCBrequired"],
    source: null,
    panel: { id: "state_id", time: "year", gname: "g_clean", treat: "treat_post", outcome: "lnppexpend" },
    drTreated: "dr_treated",
    output: ["state_id", "State", "year", "lnppexpend", "g_clean", "treat_post", "dr_treated"],
    note: "1959-1990 state-year panel with finite log spending and absorbing collective-bargaining timing.",
  },
  {
    name: "divorce-laws",
    title: "Unilateral Divorce Laws",
    file: "divorce-laws/divorce_data.csv",
    columns: ["st", "year", "div_rate", "lfdivlaw", "stpop"],
    source: null,
    panel: { id: "state_id", time: "year", gname: "g_clean", treat: "treat_post", outcome: "div_rate" },
    drTreated: "dr_treated",
    output: ["state_id", "st", "year", "div_rate", "g_clean", "treat_post", "dr_treated", "stpop"],
    note: "Balanced 1968-1985 state-year subset without AK and OK; the 2000 never-treated sentinel becomes missing timing.",
  },
  {
    name: "sentencing-laws",
    title: "Sentencing Enhancements",
    file: "sentencing-laws/sentencing_data.csv",
    columns: ["state_fips", "state_name", "year", "lnpcrrobgun", "treatment_year"],
    source: null,
    panel: { id: "state_fips", time: "year", gname: "g_clean", treat: "treat_absorbing", outcome: "lnpcrrobgun" },
    drTreated: "dr_treated",
    output: ["state_fips", "state_name", "year", "lnpcrrobgun", "g_clean", "treat_absorbing", "dr_treated"],
    note: "Complete-state panel with finite log gun-robbery rates; first treated year = adoption year + 1.",
  },
  {
    name: "bank-deregulation",
    title: "Bank Deregulation",
    file: "bank-deregulation/bank_deregulation_data.csv",
    columns: ["statefip", "state", "wrkyr", "gini", "branch_reform"],
    source: null,
    panel: { id: "statefip", time: "wrkyr", gname: "branch_g", treat: "treat_intra", outcome: "log_gini" },
    drTreated: "dr_treated",
    output: ["statefip", "state", "wrkyr", "log_gini", "branch_g", "treat_intra", "dr_treated"],
    note: "Baker-style state-year sample through 1998 with positive Gini (logged); states that reformed before 1977 dropped; the 1999 adopter (Iowa) is the only never-treated unit.",
  },
]);

export const EXAMPLE_DATASET_ORDER = Object.freeze(EXAMPLE_DATASETS.map((d) => d.name));
const DATASETS_BY_NAME = new Map(EXAMPLE_DATASETS.map((d) => [d.name, d]));

export function exampleDataset(name) {
  const spec = DATASETS_BY_NAME.get(name);
  if (!spec) {
    throw new Error(`unknown DID example dataset: ${name} (expected one of ${EXAMPLE_DATASET_ORDER.join(", ")})`);
  }
  return spec;
}

// ## Shared audit settings

// Every audit sends these settings, so all three score the same estimands.
export const AUDIT_SETTINGS = deepFreeze({
  estimators: ["cs", "sa", "bjs", "did2s", "staggered"],
  // `staggered` has no sampling-weights support; every other estimator is weighted.
  weightedEstimators: ["cs", "sa", "bjs", "did2s"],
  estimateWindow: { min_e: -10, max_e: 10 },
  eventStudyWindow: { min_e: -5, max_e: 5 },
  eventStudyEstimatorPreference: ["sa", "cs", "bjs"],
  compareEstimators: ["sa", "did2s"],
  // CS overall ATT is aggte(type = "simple"); event studies use a universal base.
  csAggregation: "simple",
  csBasePeriod: "universal",
  powerTargets: [0.5, 0.8],
  // HonestDiD (relative magnitudes) on the SA event study: the average of the
  // first `honestMaxPostPeriods` post-period effects, with at most
  // `honestMaxPrePeriods` pre periods (the MCP's defaults, pinned explicitly).
  honestTarget: "post_average",
  honestMbarGrid: [0, 0.5, 1, 1.5, 2, 3, 4, 5],
  honestMaxPrePeriods: 5,
  honestMaxPostPeriods: 5,
  // Bisection steps that refine breakdown_M between the last excluding and the
  // first covering grid value (mcp/r/step5_sensitivity.R BREAKDOWN_BISECTION_STEPS).
  honestBisectionSteps: 6,
});

// ## Benchmarks

export const TWFE_SEVERITY_LEVELS = Object.freeze(["MINIMAL", "MILD", "MODERATE", "SEVERE"]);

// The one benchmark table. CS ranges score the weighted aggte(type = "simple")
// ATT; `csCiCoversZero` null means unchecked. TWFE sets never start below the
// band implied by each panel's Bacon forbidden-comparison share (Medicaid
// insurance 5.8%, mortality 5.6%, teacher 21.9%, divorce 20.6%, sentencing
// 14.4%, bank 56.7%; bacondecomp 0.1.1 on the prepared panels).
// `allowedEstimatorFailures` documents the only estimator failure an audit may
// accept for a dataset.
export const EXAMPLE_BENCHMARKS = deepFreeze({
  "medicaid-insurance": {
    expected: "positive insurance-coverage ATT; minimal or mild TWFE risk",
    weightsVar: "W",
    csControlGroup: "notyettreated",
    csAttRange: [0.04, 0.10],
    csCiCoversZero: false,
    twfeSeverity: ["MINIMAL", "MILD"],
    hasNeverTreated: true,
    honestBreakdownInGrid: true,
    allowedEstimatorFailures: {},
  },
  "medicaid-mortality": {
    expected: "finite mortality estimates (sign differs weighted vs unweighted); TWFE risk below severe",
    weightsVar: "pop_weight",
    csControlGroup: "notyettreated",
    csAttRange: null,
    csCiCoversZero: null,
    twfeSeverity: ["MINIMAL", "MILD", "MODERATE"],
    hasNeverTreated: true,
    honestBreakdownInGrid: false,
    allowedEstimatorFailures: {},
  },
  "teacher-bargaining": {
    expected: "qualitatively null spending effect; at least mild TWFE risk",
    weightsVar: null,
    csControlGroup: "nevertreated",
    csAttRange: [-0.08, 0.08],
    csCiCoversZero: true,
    twfeSeverity: ["MILD", "MODERATE", "SEVERE"],
    hasNeverTreated: true,
    honestBreakdownInGrid: false,
    allowedEstimatorFailures: {},
  },
  "divorce-laws": {
    expected: "finite divorce-rate estimates; at least mild TWFE risk",
    weightsVar: "stpop",
    csControlGroup: "notyettreated",
    csAttRange: null,
    csCiCoversZero: null,
    twfeSeverity: ["MILD", "MODERATE", "SEVERE"],
    hasNeverTreated: true,
    honestBreakdownInGrid: false,
    allowedEstimatorFailures: {},
  },
  "sentencing-laws": {
    expected: "negative or near-zero gun-robbery ATT; TWFE risk below severe",
    weightsVar: null,
    csControlGroup: "nevertreated",
    csAttRange: [-0.5, 0.05],
    csCiCoversZero: null,
    twfeSeverity: ["MINIMAL", "MILD", "MODERATE"],
    hasNeverTreated: true,
    honestBreakdownInGrid: false,
    allowedEstimatorFailures: {},
  },
  "bank-deregulation": {
    expected: "finite robust estimates; moderate or severe TWFE risk",
    weightsVar: null,
    csControlGroup: "notyettreated",
    csAttRange: null,
    csCiCoversZero: null,
    twfeSeverity: ["MODERATE", "SEVERE"],
    // Iowa (1999 reform) is never treated within the 1977-1998 sample.
    hasNeverTreated: true,
    honestBreakdownInGrid: false,
    allowedEstimatorFailures: {
      sa: "Sun-Abraham may be rank deficient: the only never-treated unit is Iowa",
    },
  },
});

export function exampleBenchmark(name) {
  const bench = EXAMPLE_BENCHMARKS[name];
  if (!bench) throw new Error(`no benchmark for DID example dataset: ${name}`);
  return bench;
}

// Estimator-specific weights: `staggered` cannot take sampling weights.
export function weightsFor(name, estimator) {
  const { weightsVar } = exampleBenchmark(name);
  return weightsVar && AUDIT_SETTINGS.weightedEstimators.includes(estimator) ? weightsVar : null;
}

// ## Data checks

export class ExampleDataError extends Error {
  constructor(message, details) {
    super(message);
    this.name = "ExampleDataError";
    this.details = details;
  }
}

export function findMissingExampleFiles(examplesDir, names = EXAMPLE_DATASET_ORDER) {
  return names.map(exampleDataset)
    .map((spec) => ({ ...spec, path: join(examplesDir, spec.file) }))
    .filter((spec) => !existsSync(spec.path));
}

export function describeExpectedFiles(specs = EXAMPLE_DATASETS) {
  return specs.map((spec) => `  - ${spec.file}  (columns: ${spec.columns.join(", ")}; ` +
    `public source: ${spec.source ?? "not recorded in this repository"})`);
}

export function missingDataMessage(examplesDir, missing) {
  return [
    `DID Examples data missing from ${examplesDir}.`,
    `Missing ${missing.length} of ${EXAMPLE_DATASETS.length} expected source CSVs:`,
    ...describeExpectedFiles(missing),
    `Point the audits at a copy with ${EXAMPLES_DIR_FLAG} PATH or ${EXAMPLES_DIR_ENV}=PATH, ` +
      `or place the files under ${DEFAULT_EXAMPLES_DIR} (gitignored).`,
    "The data are not distributed with this repository.",
  ].join("\n");
}

// Throws ExampleDataError listing every missing file before any work starts.
export function assertExampleData(examplesDir, names = EXAMPLE_DATASET_ORDER) {
  const missing = findMissingExampleFiles(examplesDir, names);
  if (missing.length > 0) {
    throw new ExampleDataError(missingDataMessage(examplesDir, missing), {
      examplesDir,
      missing: missing.map((spec) => spec.file),
    });
  }
}

function readSource(spec, path) {
  const { header, rows } = readCsvWithHeader(path);
  const absent = spec.columns.filter((col) => !header.includes(col));
  if (absent.length > 0) {
    throw new ExampleDataError(
      `${path} lacks required column(s) ${absent.join(", ")}; expected ${spec.columns.join(", ")}.`,
      { path, missingColumns: absent },
    );
  }
  if (rows.length === 0) throw new ExampleDataError(`${path} has a header but no data rows.`, { path });
  return rows;
}

// ## Preparation

function preparedRecord(spec, { source, path, drTimes }) {
  const bench = exampleBenchmark(spec.name);
  const { id, time, gname, treat, outcome } = spec.panel;
  const weights = bench.weightsVar ? { weights_var: bench.weightsVar } : {};
  return deepFreeze({
    name: spec.name,
    title: spec.title,
    source,
    path,
    preparationNote: spec.note,
    expected: bench.expected,
    loadArgs: { path, id_var: id, time_var: time, treat_timing_var: gname, treat_var: treat, outcome_var: outcome },
    drdid: { outcome_var: outcome, treated_var: spec.drTreated, time_values: drTimes, ...weights },
    skill: {
      csv: path,
      id_var: id,
      time_var: time,
      gname_var: gname,
      treat_post_var: treat,
      outcome_var: outcome,
      control_group: bench.csControlGroup,
      weights_var: bench.weightsVar,
      has_never_treated: bench.hasNeverTreated,
    },
  });
}

export function prepareDidExampleDatasets({ examplesDir, tmpDir, names = EXAMPLE_DATASET_ORDER }) {
  assertExampleData(examplesDir, names);
  mkdirSync(tmpDir, { recursive: true });
  return names.map((name) => {
    const spec = exampleDataset(name);
    const source = join(examplesDir, spec.file);
    const { rows, drTimes } = EXAMPLE_TRANSFORMS[name](readSource(spec, source));
    const path = join(tmpDir, `${name}.csv`);
    writeCsv(path, rows, spec.output);
    return preparedRecord(spec, { source, path, drTimes });
  });
}

// Settings the R fallback audit needs so it fits the same estimands.
export function skillAuditSettings() {
  const s = AUDIT_SETTINGS;
  return {
    weighted_estimators: s.weightedEstimators,
    cs_base_period: s.csBasePeriod,
    event_window: [s.eventStudyWindow.min_e, s.eventStudyWindow.max_e],
    power_targets: s.powerTargets,
    honest_target: s.honestTarget,
    mbar_grid: s.honestMbarGrid,
    honest_max_pre: s.honestMaxPrePeriods,
    honest_max_post: s.honestMaxPostPeriods,
    honest_bisection_steps: s.honestBisectionSteps,
  };
}

export function prepareSkillRecipeDatasets(options) {
  const settings = skillAuditSettings();
  return prepareDidExampleDatasets(options).map((prepared) => ({
    name: prepared.name,
    title: prepared.title,
    ...prepared.skill,
    settings,
  }));
}
