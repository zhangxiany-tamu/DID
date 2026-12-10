// Pure transforms from the six DID Examples source CSVs to the validation
// panels shared by the MCP and skill-fallback audits. Each transform takes
// parsed source rows and returns new rows plus the DRDID two-period slice;
// nothing here reads or writes files.
//
// ## Contents
// - [Shared helpers](#shared-helpers)
// - [Medicaid](#medicaid)
// - [Teacher bargaining and divorce laws](#teacher-bargaining-and-divorce-laws)
// - [Sentencing and bank deregulation](#sentencing-and-bank-deregulation)
// - [Registry](#registry)

import { countBy, groupBy, num, uniqueSorted, weightedMean, withMappedId } from "./csv-utils.mjs";

// ## Shared helpers

const MORTALITY_EXCLUDED_STFIPS = new Set(["10", "11", "25", "36", "50"]);
const MORTALITY_COHORTS = [2014, 2015, 2016, 2019];
const TEACHER_YEARS = { first: 1959, last: 1990 };
const TEACHER_DR_COHORTS = { first: 1960, last: 1980 };
const DIVORCE_YEARS = { first: 1968, last: 1985 };
const DIVORCE_DR_COHORTS = { first: 1969, last: 1977 };
const DIVORCE_EXCLUDED_STATES = new Set(["AK", "OK"]);
const DIVORCE_NEVER_SENTINEL = 2000;
const SENTENCING_DR_MIN_EXCLUSIVE = 1970;
const BANK_LAST_YEAR = 1998;
const BANK_FIRST_REFORM_EXCLUSIVE = 1976;

const flag = (condition) => (condition ? "1" : "0");

// Most common cohort by row count among cohorts passing `accept`. Ties keep
// the cohort seen first. Returns NaN when no cohort qualifies.
export function modalCohort(rows, cohortOf, accept) {
  let best = NaN;
  let bestCount = -1;
  for (const [key, count] of countBy(rows, (row) => String(cohortOf(row))).entries()) {
    const cohort = Number(key);
    if (Number.isFinite(cohort) && accept(cohort) && count > bestCount) {
      best = cohort;
      bestCount = count;
    }
  }
  return best;
}

// Keeps rows of units observed in every one of `nPeriods` periods.
function keepCompleteUnits(rows, unitCol, nPeriods) {
  const counts = countBy(rows, (row) => row[unitCol]);
  return rows.filter((row) => counts.get(row[unitCol]) === nPeriods);
}

// Two-period DRDID slice around the modal cohort, or the documented fallback.
function drTimes(cohort, offsets, fallback) {
  return Number.isFinite(cohort) ? [cohort + offsets[0], cohort + offsets[1]] : fallback;
}

// ## Medicaid

function medicaidInsurance(sourceRows) {
  const rows = withMappedId(sourceRows, "stfips", "state_id").map((row) => {
    const g = num(row.yexp2);
    return {
      ...row,
      yexp2_clean: Number.isFinite(g) ? String(g) : "",
      treat_post: flag(Number.isFinite(g) && num(row.year) >= g),
      dr_treated_2014: flag(g === 2014),
    };
  });
  return { rows, drTimes: [2013, 2014] };
}

function mortalityStateYear(groupRows) {
  const first = groupRows[0];
  const year = num(first.year);
  const yaca = num(first.yaca);
  const cohort = MORTALITY_COHORTS.includes(yaca) ? yaca : NaN;
  const pop = groupRows.reduce((sum, row) => {
    const value = num(row.population_20_64);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);
  return {
    state_id: String(first.stfips),
    state: first.state,
    year: String(year),
    mortality_rate: String(weightedMean(groupRows, "crude_rate_20_64", "population_20_64")),
    first_treat: Number.isFinite(cohort) ? String(cohort) : "",
    treat_post: flag(Number.isFinite(cohort) && year >= cohort),
    dr_treated_2014: flag(cohort === 2014),
    pop_weight: String(pop),
  };
}

function medicaidMortality(sourceRows) {
  const counties = sourceRows.filter((row) =>
    !MORTALITY_EXCLUDED_STFIPS.has(String(num(row.stfips))) &&
    Number.isFinite(num(row.crude_rate_20_64)));
  const groups = groupBy(counties, (row) => `${row.stfips}::${row.year}`);
  const rows = [...groups.values()].map(mortalityStateYear)
    .sort((a, b) => Number(a.state_id) - Number(b.state_id) || Number(a.year) - Number(b.year));
  return { rows, drTimes: [2013, 2014] };
}

// ## Teacher bargaining and divorce laws

function teacherBargaining(sourceRows) {
  const inSample = sourceRows.filter((row) => {
    const year = num(row.year);
    return year >= TEACHER_YEARS.first && year <= TEACHER_YEARS.last &&
      Number.isFinite(num(row.lnppexpend));
  });
  const mapped = withMappedId(inSample, "State", "state_id");
  const bestG = modalCohort(mapped, (row) => num(row.YearCBrequired),
    (c) => c >= TEACHER_DR_COHORTS.first && c <= TEACHER_DR_COHORTS.last);
  const rows = mapped.map((row) => {
    const g = num(row.YearCBrequired);
    return {
      ...row,
      g_clean: Number.isFinite(g) ? String(g) : "",
      treat_post: flag(Number.isFinite(g) && num(row.year) >= g),
      dr_treated: flag(Number.isFinite(g) && g === bestG),
    };
  });
  return { rows, drTimes: drTimes(bestG, [-1, 0], [1964, 1965]) };
}

function divorceLaws(sourceRows) {
  const inSample = sourceRows.filter((row) => {
    const year = num(row.year);
    return !DIVORCE_EXCLUDED_STATES.has(row.st) && year >= DIVORCE_YEARS.first &&
      year <= DIVORCE_YEARS.last && Number.isFinite(num(row.div_rate));
  });
  const nYears = uniqueSorted(inSample.map((row) => row.year)).length;
  const complete = withMappedId(keepCompleteUnits(inSample, "st", nYears), "st", "state_id");
  const bestG = modalCohort(complete, (row) => num(row.lfdivlaw),
    (c) => c >= DIVORCE_DR_COHORTS.first && c <= DIVORCE_DR_COHORTS.last);
  const rows = complete.map((row) => {
    const g = num(row.lfdivlaw);
    const never = !Number.isFinite(g) || g === DIVORCE_NEVER_SENTINEL;
    return {
      ...row,
      g_clean: never ? "" : String(g),
      treat_post: flag(!never && num(row.year) >= g),
      dr_treated: flag(Number.isFinite(g) && g === bestG),
    };
  });
  return { rows, drTimes: drTimes(bestG, [-1, 0], [1968, 1969]) };
}

// ## Sentencing and bank deregulation

function sentencingLaws(sourceRows) {
  const observed = sourceRows.filter((row) => Number.isFinite(num(row.lnpcrrobgun)));
  const nYears = uniqueSorted(observed.map((row) => row.year)).length;
  const complete = keepCompleteUnits(observed, "state_fips", nYears);
  const bestG = modalCohort(complete, (row) => num(row.treatment_year),
    (c) => c > SENTENCING_DR_MIN_EXCLUSIVE);
  const rows = complete.map((row) => {
    const adoption = num(row.treatment_year);
    // Laws take effect the year after adoption: first treated year = adoption + 1.
    const g = adoption > 0 ? adoption + 1 : NaN;
    return {
      ...row,
      g_clean: Number.isFinite(g) ? String(g) : "",
      treat_absorbing: flag(Number.isFinite(g) && num(row.year) >= g),
      dr_treated: flag(Number.isFinite(adoption) && adoption === bestG),
    };
  });
  return { rows, drTimes: drTimes(bestG, [0, 1], [1975, 1976]) };
}

function bankDeregulation(sourceRows) {
  const inSample = sourceRows.filter((row) => {
    const gini = num(row.gini);
    return num(row.wrkyr) <= BANK_LAST_YEAR && num(row.branch_reform) > BANK_FIRST_REFORM_EXCLUSIVE &&
      Number.isFinite(gini) && gini > 0;
  });
  const bestG = modalCohort(inSample, (row) => num(row.branch_reform),
    (c) => c > BANK_FIRST_REFORM_EXCLUSIVE && c <= BANK_LAST_YEAR);
  const rows = inSample.map((row) => {
    const g = num(row.branch_reform);
    // Reforms after the sample end (e.g. Iowa, 1999) are never treated in sample.
    return {
      ...row,
      branch_g: g > BANK_LAST_YEAR ? "0" : String(g),
      treat_intra: flag(g <= BANK_LAST_YEAR && num(row.wrkyr) >= g),
      log_gini: String(Math.log(num(row.gini))),
      dr_treated: flag(Number.isFinite(g) && g === bestG),
    };
  });
  return { rows, drTimes: drTimes(bestG, [-1, 0], [1978, 1979]) };
}

// ## Registry

export const EXAMPLE_TRANSFORMS = Object.freeze({
  "medicaid-insurance": medicaidInsurance,
  "medicaid-mortality": medicaidMortality,
  "teacher-bargaining": teacherBargaining,
  "divorce-laws": divorceLaws,
  "sentencing-laws": sentencingLaws,
  "bank-deregulation": bankDeregulation,
});
