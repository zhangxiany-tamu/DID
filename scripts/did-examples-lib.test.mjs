import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { readCsv } from "./csv-utils.mjs";
import {
  AUDIT_SETTINGS,
  DEFAULT_EXAMPLES_DIR,
  EXAMPLE_BENCHMARKS,
  EXAMPLE_DATASETS,
  EXAMPLE_DATASET_ORDER,
  ExampleDataError,
  REPO_ROOT,
  TWFE_SEVERITY_LEVELS,
  assertExampleData,
  prepareDidExampleDatasets,
  prepareSkillRecipeDatasets,
  resolveExamplesDir,
  skillAuditSettings,
  weightsFor,
} from "./did-examples-lib.mjs";
import { EXAMPLE_TRANSFORMS } from "./did-examples-prepare.mjs";
import {
  BANK_ZERO_GINI,
  DIVORCE_GAPS,
  MORTALITY_MISSING,
  SENTENCING_MISSING,
  SYNTHETIC_SOURCES,
  TEACHER_MISSING,
  writeSyntheticExamples,
} from "./fixtures/did-examples-synthetic.mjs";

// ## Contents
// - [Location](#location)
// - [Missing data](#missing-data)
// - [Prepared panels from realistic synthetic CSVs](#prepared-panels-from-realistic-synthetic-csvs)
// - [Benchmark table](#benchmark-table)

function withSyntheticExamples(fn) {
  const root = mkdtempSync(join(tmpdir(), "did examples "));
  const examplesDir = join(root, "examples");
  try {
    writeSyntheticExamples(examplesDir);
    const prepared = prepareDidExampleDatasets({ examplesDir, tmpDir: join(root, "prepared") });
    const panels = Object.fromEntries(prepared.map((p) => [p.name, { prepared: p, rows: readCsv(p.path) }]));
    return fn({ root, examplesDir, panels });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const unitsWhere = (rows, idCol, predicate) => [...new Set(rows.filter(predicate).map((r) => r[idCol]))];
const rowFor = (rows, match) => rows.find((r) => Object.entries(match).every(([k, v]) => r[k] === String(v)));

// ## Location

test("examples directory precedence is flag, then environment, then the gitignored repo default", () => {
  assert.equal(resolveExamplesDir({ cliValue: "/data/a", env: { DID_EXAMPLES_DIR: "/data/b" } }), "/data/a");
  assert.equal(resolveExamplesDir({ env: { DID_EXAMPLES_DIR: "/data/b" } }), "/data/b");
  assert.equal(resolveExamplesDir({ env: { DID_EXAMPLES_DIR: "" } }), DEFAULT_EXAMPLES_DIR);
  assert.equal(resolveExamplesDir({ cliValue: "rel/dir", env: {} }), resolve("rel/dir"));
  assert.equal(DEFAULT_EXAMPLES_DIR, join(REPO_ROOT, "validation-data", "did-examples"));
  assert.doesNotMatch(DEFAULT_EXAMPLES_DIR, /DID Examples/);
});

// ## Missing data

test("missing data fails early with every expected file, its columns and how to point at the data", () => {
  const empty = mkdtempSync(join(tmpdir(), "did-empty-"));
  try {
    assert.throws(() => assertExampleData(empty), (error) => {
      assert.ok(error instanceof ExampleDataError);
      for (const spec of EXAMPLE_DATASETS) {
        assert.match(error.message, new RegExp(spec.file.replace(".", "\\.")));
        assert.match(error.message, new RegExp(spec.columns.join(", ")));
      }
      assert.match(error.message, /--examples-dir PATH/);
      assert.match(error.message, /DID_EXAMPLES_DIR=PATH/);
      assert.ok(error.message.includes(DEFAULT_EXAMPLES_DIR));
      assert.match(error.message, /public source: not recorded/);
      assert.equal(error.details.missing.length, 6);
      return true;
    });
    assert.throws(() => prepareDidExampleDatasets({ examplesDir: empty, tmpDir: join(empty, "t") }),
      ExampleDataError);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("partly missing data names only the missing files; a missing column is reported by name", () => {
  const root = mkdtempSync(join(tmpdir(), "did-partial-"));
  try {
    writeSyntheticExamples(root);
    unlinkSync(join(root, SYNTHETIC_SOURCES["divorce-laws"].file));
    assert.throws(() => assertExampleData(root), (error) => {
      assert.deepEqual(error.details.missing, ["divorce-laws/divorce_data.csv"]);
      assert.doesNotMatch(error.message, /ehec_data/);
      return true;
    });
    assert.doesNotThrow(() => assertExampleData(root, ["medicaid-insurance"]));
    writeFileSync(join(root, SYNTHETIC_SOURCES["medicaid-insurance"].file), "stfips,year,dins,W\nx,2010,0.5,1\n");
    assert.throws(() => prepareDidExampleDatasets({ examplesDir: root, tmpDir: join(root, "t"),
      names: ["medicaid-insurance"] }), /lacks required column\(s\) yexp2/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ## Prepared panels from realistic synthetic CSVs

test("Medicaid insurance keeps all state-years, maps string states to ids and keeps weights", () => {
  withSyntheticExamples(({ panels }) => {
    const { rows, prepared } = panels["medicaid-insurance"];
    assert.equal(rows.length, 8 * 12);
    assert.equal(rowFor(rows, { stfips: "alabama", year: 2010 }).state_id, "1");
    assert.equal(rowFor(rows, { stfips: "delaware", year: 2010 }).state_id, "8");
    assert.equal(rowFor(rows, { stfips: "alabama", year: 2015 }).yexp2_clean, "");
    assert.equal(rowFor(rows, { stfips: "arizona", year: 2013 }).treat_post, "0");
    assert.equal(rowFor(rows, { stfips: "arizona", year: 2014 }).treat_post, "1");
    assert.equal(rowFor(rows, { stfips: "alaska", year: 2019 }).dr_treated_2014, "0");
    assert.equal(rowFor(rows, { stfips: "alaska", year: 2019 }).W, "101000");
    assert.deepEqual(prepared.drdid, { outcome_var: "dins", treated_var: "dr_treated_2014",
      time_values: [2013, 2014], weights_var: "W" });
    assert.equal(prepared.loadArgs.treat_timing_var, "yexp2_clean");
  });
});

test("Medicaid mortality aggregates counties with population weights and drops excluded states", () => {
  withSyntheticExamples(({ panels }) => {
    const { rows } = panels["medicaid-mortality"];
    assert.equal(rows.length, 7 * 11);
    assert.equal(rows.filter((r) => r.state_id === "10").length, 0);
    const both = rowFor(rows, { state_id: 1, year: 2010 });
    const expected = (1 * 10100 * (321 - 0.1) + 1 * 20100 * (341 - 0.1)) / 30200;
    assert.ok(Math.abs(Number(both.mortality_rate) - expected) < 1e-9);
    assert.equal(both.pop_weight, "30200");
    // County 2 of state 4 lacks a rate in 2012, so only county 1 contributes.
    const single = rowFor(rows, { state_id: MORTALITY_MISSING.stfips, year: MORTALITY_MISSING.year });
    assert.ok(Math.abs(Number(single.mortality_rate) - (320 + 3 - 0.4)) < 1e-9);
    assert.equal(single.pop_weight, String(10000 + 400));
    assert.equal(rowFor(rows, { state_id: 12, year: 2019 }).first_treat, "");
    assert.equal(rowFor(rows, { state_id: 51, year: 2019 }).treat_post, "1");
    assert.equal(rowFor(rows, { state_id: 5, year: 2014 }).dr_treated_2014, "1");
  });
});

test("teacher bargaining trims to 1959-1990, drops missing outcomes and picks the modal cohort", () => {
  withSyntheticExamples(({ panels }) => {
    const { rows, prepared } = panels["teacher-bargaining"];
    assert.equal(rows.length, 8 * 32 - 1);
    assert.ok(rows.every((r) => Number(r.year) >= 1959 && Number(r.year) <= 1990));
    assert.equal(rowFor(rows, TEACHER_MISSING), undefined);
    assert.deepEqual(unitsWhere(rows, "State", (r) => r.dr_treated === "1").sort(),
      ["California", "Connecticut", "Florida"]);
    assert.deepEqual(prepared.drdid.time_values, [1964, 1965]);
    assert.equal(prepared.drdid.weights_var, undefined);
    assert.equal(rowFor(rows, { State: "Georgia", year: 1986 }).treat_post, "0");
    assert.equal(rowFor(rows, { State: "Georgia", year: 1987 }).g_clean, "1987");
    assert.equal(rowFor(rows, { State: "Alabama", year: 1970 }).g_clean, "");
  });
});

test("divorce laws keep complete 1968-1985 states and recode the 2000 sentinel", () => {
  withSyntheticExamples(({ panels }) => {
    const { rows, prepared } = panels["divorce-laws"];
    const states = unitsWhere(rows, "st", () => true).sort();
    assert.deepEqual(states, ["AL", "CA", "CO", "CT", "NV", "NY", "PA", "TX", "WA"]);
    assert.ok(!states.includes(DIVORCE_GAPS.missingYear.st) && !states.includes(DIVORCE_GAPS.missingOutcome.st));
    assert.equal(rows.length, 9 * 18);
    assert.equal(rowFor(rows, { st: "NY", year: 1980 }).g_clean, "");
    assert.equal(rowFor(rows, { st: "NY", year: 1980 }).treat_post, "0");
    assert.ok(rows.filter((r) => r.st === "NV").every((r) => r.treat_post === "1"));
    assert.deepEqual(unitsWhere(rows, "st", (r) => r.dr_treated === "1").sort(), ["AL", "CO", "WA"]);
    assert.deepEqual(prepared.drdid.time_values, [1970, 1971]);
    assert.equal(prepared.drdid.weights_var, "stpop");
  });
});

test("sentencing laws keep complete states and start treatment the year after adoption", () => {
  withSyntheticExamples(({ panels }) => {
    const { rows, prepared } = panels["sentencing-laws"];
    assert.equal(rows.length, 7 * 38);
    assert.equal(rows.filter((r) => r.state_fips === String(SENTENCING_MISSING.state_fips)).length, 0);
    assert.equal(rowFor(rows, { state_fips: 1, year: 1990 }).g_clean, "");
    assert.equal(rowFor(rows, { state_fips: 6, year: 1990 }).g_clean, "");
    assert.equal(rowFor(rows, { state_fips: 2, year: 1975 }).treat_absorbing, "0");
    assert.equal(rowFor(rows, { state_fips: 2, year: 1976 }).treat_absorbing, "1");
    assert.equal(rowFor(rows, { state_fips: 9, year: 1980 }).g_clean, "1970");
    assert.deepEqual(unitsWhere(rows, "state_fips", (r) => r.dr_treated === "1").sort(), ["2", "4", "8"]);
    assert.deepEqual(prepared.drdid.time_values, [1975, 1976]);
  });
});

test("bank deregulation keeps 1998-or-earlier positive Gini rows with Iowa never treated", () => {
  withSyntheticExamples(({ panels }) => {
    const { rows, prepared } = panels["bank-deregulation"];
    assert.equal(rows.length, 7 * 23 - 1);
    assert.ok(rows.every((r) => Number(r.wrkyr) <= 1998));
    assert.equal(rows.filter((r) => r.state === "AZ").length, 0);
    assert.equal(rowFor(rows, BANK_ZERO_GINI), undefined);
    assert.ok(rows.filter((r) => r.state === "IA").every((r) => r.branch_g === "0" && r.treat_intra === "0"));
    const al = rowFor(rows, { state: "AL", wrkyr: 1981 });
    assert.equal(al.treat_intra, "1");
    assert.ok(Math.abs(Number(al.log_gini) - Math.log(0.3 + 0.002 * 5 + 0.001)) < 1e-12);
    assert.deepEqual(unitsWhere(rows, "state", (r) => r.dr_treated === "1").sort(), ["AL", "CA"]);
    assert.deepEqual(prepared.drdid.time_values, [1980, 1981]);
  });
});

test("every prepared panel has the never-treated units its benchmark declares", () => {
  withSyntheticExamples(({ panels }) => {
    for (const name of EXAMPLE_DATASET_ORDER) {
      const { prepared, rows } = panels[name];
      const { id_var, treat_timing_var } = prepared.loadArgs;
      const never = unitsWhere(rows, id_var, (r) => r[treat_timing_var] === "" || r[treat_timing_var] === "0");
      assert.equal(never.length > 0, EXAMPLE_BENCHMARKS[name].hasNeverTreated, name);
    }
    assert.deepEqual(unitsWhere(panels["bank-deregulation"].rows, "state", (r) => r.branch_g === "0"), ["IA"]);
  });
});

test("transforms return new rows and leave parsed source rows unchanged", () => {
  const root = mkdtempSync(join(tmpdir(), "did-immutable-"));
  try {
    for (const { name, path } of writeSyntheticExamples(root)) {
      const source = readCsv(path);
      const snapshot = structuredClone(source);
      const { rows } = EXAMPLE_TRANSFORMS[name](source);
      assert.deepEqual(source, snapshot, name);
      assert.ok(rows.every((row) => !source.includes(row)), name);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("skill configs carry the benchmark's weights, control group, never-treated flag and shared settings", () => {
  const root = mkdtempSync(join(tmpdir(), "did-skill-"));
  try {
    writeSyntheticExamples(join(root, "examples"));
    const configs = prepareSkillRecipeDatasets({ examplesDir: join(root, "examples"), tmpDir: join(root, "t") });
    assert.deepEqual(configs.map((c) => c.name), EXAMPLE_DATASET_ORDER);
    for (const config of configs) {
      const bench = EXAMPLE_BENCHMARKS[config.name];
      assert.equal(config.weights_var, bench.weightsVar);
      assert.equal(config.control_group, bench.csControlGroup);
      assert.equal(config.has_never_treated, bench.hasNeverTreated);
      assert.deepEqual(config.settings.mbar_grid, AUDIT_SETTINGS.honestMbarGrid);
      assert.deepEqual(config.settings.weighted_estimators, AUDIT_SETTINGS.weightedEstimators);
      assert.equal(config.settings.cs_base_period, "universal");
    }
    assert.equal(configs.find((c) => c.name === "bank-deregulation").has_never_treated, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("skill settings keys match REQUIRED_SETTINGS in audit-skill-recipes.R", () => {
  const rSource = readFileSync(resolve(REPO_ROOT, "skill/scripts/audit-skill-recipes.R"), "utf8");
  const block = rSource.match(/^REQUIRED_SETTINGS <- c\(([^)]*)\)/m)?.[1] ?? "";
  const required = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(required.length > 0, "REQUIRED_SETTINGS not found in audit-skill-recipes.R");
  assert.deepEqual(Object.keys(skillAuditSettings()).sort(), required.sort());
});

// ## Benchmark table

test("the benchmark table covers every dataset with valid, internally consistent expectations", () => {
  assert.deepEqual(Object.keys(EXAMPLE_BENCHMARKS).sort(), [...EXAMPLE_DATASET_ORDER].sort());
  for (const spec of EXAMPLE_DATASETS) {
    const bench = EXAMPLE_BENCHMARKS[spec.name];
    const levels = bench.twfeSeverity.map((s) => TWFE_SEVERITY_LEVELS.indexOf(s));
    assert.ok(levels.every((i) => i >= 0), spec.name);
    assert.deepEqual(levels, levels.map((_, k) => levels[0] + k), `${spec.name}: contiguous severities`);
    if (bench.csAttRange) assert.ok(bench.csAttRange[0] < bench.csAttRange[1], spec.name);
    if (bench.weightsVar) assert.ok(spec.output.includes(bench.weightsVar), spec.name);
    assert.ok(["nevertreated", "notyettreated"].includes(bench.csControlGroup), spec.name);
    for (const estimator of Object.keys(bench.allowedEstimatorFailures)) {
      assert.ok(AUDIT_SETTINGS.estimators.includes(estimator), spec.name);
    }
    assert.equal(weightsFor(spec.name, "staggered"), null);
    assert.equal(weightsFor(spec.name, "cs"), bench.weightsVar);
  }
  assert.throws(() => { EXAMPLE_BENCHMARKS["medicaid-insurance"].csAttRange[0] = 0; }, TypeError);
});
