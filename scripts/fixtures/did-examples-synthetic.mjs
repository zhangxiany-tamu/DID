// Realistic synthetic stand-ins for the six DID Examples source CSVs.
//
// Each file has the real column names, value coding (NA, sentinel and zero
// never-treated codes, string state identifiers, quoted R-style headers) and
// the edge cases the preparation code must handle: rows outside the sample
// window, missing outcomes, incomplete units, excluded states, always-treated
// units and non-positive outcomes. Values are deterministic formulas, so tests
// can assert exact prepared output. The data are fabricated; they only mimic
// the shape of the real panels.
//
// ## Contents
// - [Writers](#writers)
// - [Datasets](#datasets)
// - [Public API](#public-api)

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// ## Writers

const R_NA = "NA";

function rCsvValue(value) {
  if (value === null || value === undefined) return R_NA;
  return typeof value === "string" ? `"${value.replaceAll('"', '""')}"` : String(value);
}

function writeRCsv(path, columns, rows) {
  mkdirSync(dirname(path), { recursive: true });
  const header = columns.map((col) => `"${col}"`).join(",");
  const body = rows.map((row) => columns.map((col) => rCsvValue(row[col])).join(","));
  writeFileSync(path, `${[header, ...body].join("\n")}\n`);
}

function range(from, to) {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

function round(value, digits = 6) {
  return Number(value.toFixed(digits));
}

// ## Datasets

const EHEC_STATES = [
  ["alabama", null], ["alaska", 2015], ["arizona", 2014], ["arkansas", 2014],
  ["california", 2014], ["colorado", null], ["connecticut", 2016], ["delaware", 2019],
];

function medicaidInsuranceRows() {
  return EHEC_STATES.flatMap(([state, g], s) => range(2008, 2019).map((year) => ({
    stfips: state,
    year,
    dins: round(0.6 + 0.01 * (year - 2008) + 0.005 * s + (g !== null && year >= g ? 0.05 : 0)),
    yexp2: g,
    W: 100000 + 1000 * s,
  })));
}

// [stfips, state, yaca]; 10 (Delaware) is excluded by the preparation code and
// a 2023 adopter falls outside the retained cohorts, so it is never-treated.
const MORTALITY_STATES = [
  [1, "Alabama", null], [4, "Arizona", 2014], [5, "Arkansas", 2014], [10, "Delaware", 2014],
  [12, "Florida", 2023], [18, "Indiana", 2015], [22, "Louisiana", 2016], [51, "Virginia", 2019],
];
export const MORTALITY_MISSING = Object.freeze({ stfips: 4, county: 2, year: 2012 });

function medicaidMortalityRows() {
  return MORTALITY_STATES.flatMap(([stfips, state, yaca]) => [1, 2].flatMap((county) =>
    range(2009, 2019).map((year) => {
      const missing = stfips === MORTALITY_MISSING.stfips && county === MORTALITY_MISSING.county &&
        year === MORTALITY_MISSING.year;
      return {
        county_code: stfips * 1000 + county,
        county_name: `${state} County ${county}`,
        state,
        stfips,
        year,
        yaca,
        population_20_64: 10000 * county + 100 * stfips,
        crude_rate_20_64: missing ? null : round(300 + county * 20 + (year - 2009) - stfips / 10),
      };
    })));
}

// [State, YearCBrequired]; 1965 is the modal cohort inside 1960-1980 and the
// 1987 adopter is treated but outside the DRDID cohort search window.
const TEACHER_STATES = [
  ["Alabama", null], ["Alaska", 1970], ["Arizona", null], ["California", 1965],
  ["Connecticut", 1965], ["Delaware", 1970], ["Florida", 1965], ["Georgia", 1987],
];
export const TEACHER_MISSING = Object.freeze({ State: "Georgia", year: 1975 });

function teacherBargainingRows() {
  return TEACHER_STATES.flatMap(([State, g], s) => range(1955, 1995).map((year) => ({
    State,
    stateabbrev: State.slice(0, 2).toUpperCase(),
    year,
    lnppexpend: State === TEACHER_MISSING.State && year === TEACHER_MISSING.year ? null :
      round(6 + 0.03 * (year - 1955) + 0.01 * s),
    YearCBrequired: g,
  })));
}

// [st, lfdivlaw]; AK/OK are excluded, 2000 is the never-treated sentinel, NV
// adopted before the 1968-1985 window (always treated in sample), MA misses
// one year and SD has a missing outcome, so both are incomplete and dropped.
const DIVORCE_STATES = [
  ["AK", 1935], ["AL", 1971], ["CA", 1970], ["CO", 1971], ["CT", 1973], ["MA", 1975],
  ["NV", 1967], ["NY", 2000], ["OK", 1953], ["PA", 2000], ["SD", 1985], ["TX", 1970],
  ["WA", 1971],
];
export const DIVORCE_GAPS = Object.freeze({ missingYear: { st: "MA", year: 1975 },
  missingOutcome: { st: "SD", year: 1980 } });

function divorceLawsRows() {
  return DIVORCE_STATES.flatMap(([st, g], s) => range(1956, 1988)
    .filter((year) => !(st === DIVORCE_GAPS.missingYear.st && year === DIVORCE_GAPS.missingYear.year))
    .map((year) => ({
      st,
      year,
      div_rate: st === DIVORCE_GAPS.missingOutcome.st && year === DIVORCE_GAPS.missingOutcome.year ?
        null : round(2 + 0.1 * (year - 1956) + 0.05 * s + (g < 2000 && year >= g ? 0.4 : 0)),
      lfdivlaw: g,
      stpop: 500000 + 25000 * s,
    })));
}

// [state_fips, state_name, treatment_year]; 0 or NA means never adopted and
// 1969 is an adopter outside the DRDID cohort search (> 1970).
const SENTENCING_STATES = [
  [1, "Alabama", 0], [2, "Alaska", 1975], [4, "Arizona", 1975], [5, "Arkansas", 1980],
  [6, "California", null], [8, "Colorado", 1975], [9, "Connecticut", 1969], [10, "Delaware", 1975],
];
export const SENTENCING_MISSING = Object.freeze({ state_fips: 10, year: 1990 });

function sentencingLawsRows() {
  return SENTENCING_STATES.flatMap(([state_fips, state_name, adoption]) => range(1970, 2007)
    .map((year) => ({
      state_fips,
      state_name,
      year,
      lnpcrrobgun: state_fips === SENTENCING_MISSING.state_fips && year === SENTENCING_MISSING.year ?
        null : round(3 - 0.01 * (year - 1970) + 0.02 * state_fips),
      treatment_year: adoption,
    })));
}

// [statefip, state, branch_reform]; AZ reformed before 1977 (dropped), IA in
// 1999 (never-treated after the 1998 cutoff) and DE has one zero Gini row.
const BANK_STATES = [
  [1, "AL", 1981], [4, "AZ", 1970], [5, "AR", 1994], [6, "CA", 1981],
  [8, "CO", 1991], [9, "CT", 1980], [10, "DE", 1985], [19, "IA", 1999],
];
export const BANK_ZERO_GINI = Object.freeze({ statefip: 10, wrkyr: 1990 });

function bankDeregulationRows() {
  return BANK_STATES.flatMap(([statefip, state, branch_reform]) => range(1976, 2006).map((wrkyr) => ({
    statefip,
    state,
    wrkyr,
    gini: statefip === BANK_ZERO_GINI.statefip && wrkyr === BANK_ZERO_GINI.wrkyr ? 0 :
      round(0.3 + 0.002 * (wrkyr - 1976) + 0.001 * statefip),
    branch_reform,
  })));
}

// ## Public API

export const SYNTHETIC_SOURCES = Object.freeze({
  "medicaid-insurance": {
    file: "medicaid-insurance/ehec_data.csv",
    columns: ["stfips", "year", "dins", "yexp2", "W"],
    rows: medicaidInsuranceRows,
  },
  "medicaid-mortality": {
    file: "medicaid-mortality/county_mortality_data.csv",
    columns: ["county_code", "county_name", "state", "stfips", "year", "yaca",
      "population_20_64", "crude_rate_20_64"],
    rows: medicaidMortalityRows,
  },
  "teacher-bargaining": {
    file: "teacher-bargaining/paglayan_dataset.csv",
    columns: ["State", "stateabbrev", "year", "lnppexpend", "YearCBrequired"],
    rows: teacherBargainingRows,
  },
  "divorce-laws": {
    file: "divorce-laws/divorce_data.csv",
    columns: ["st", "year", "div_rate", "lfdivlaw", "stpop"],
    rows: divorceLawsRows,
  },
  "sentencing-laws": {
    file: "sentencing-laws/sentencing_data.csv",
    columns: ["state_fips", "state_name", "year", "lnpcrrobgun", "treatment_year"],
    rows: sentencingLawsRows,
  },
  "bank-deregulation": {
    file: "bank-deregulation/bank_deregulation_data.csv",
    columns: ["statefip", "state", "wrkyr", "gini", "branch_reform"],
    rows: bankDeregulationRows,
  },
});

export function writeSyntheticExamples(examplesDir, names = Object.keys(SYNTHETIC_SOURCES)) {
  return names.map((name) => {
    const source = SYNTHETIC_SOURCES[name];
    if (!source) throw new Error(`no synthetic source for DID example dataset: ${name}`);
    const path = join(examplesDir, source.file);
    writeRCsv(path, source.columns, source.rows());
    return { name, path };
  });
}
