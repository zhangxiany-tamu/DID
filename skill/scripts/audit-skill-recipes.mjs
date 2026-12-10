#!/usr/bin/env node
// ============================================================================
// did-analysis skill — 5-step fallback recipe audit (Node driver)
// ============================================================================
// Tests the skill's code-generation fallback (the R recipes in
// skill/references/did-step-{1..5}-*.md) without the MCP:
// 1. Prepares the DID Examples CSVs with the shared helper.
// 2. Runs audit-skill-recipes.R once per dataset, each in its own Rscript
//    process with its own time limit.
// 3. Scores the results with the scorers and benchmark table the MCP audits
//    use, and rewrites the reports after every dataset:
//      skill/validation-output/audit-skill-recipes-<RUN_ID>.{md,json}
// Run with --help for options.
//
// ## Contents
// - [Options](#options)
// - [Recipe runs](#recipe-runs)
// - [Scoring](#scoring)
// - [Reporting](#reporting)
// - [Main](#main)

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AUDIT_SETTINGS,
  EXAMPLES_DIR_ENV,
  EXAMPLE_BENCHMARKS,
  EXAMPLE_DATASET_ORDER,
  ExampleDataError,
  exampleBenchmark,
  fmt,
  prepareSkillRecipeDatasets,
  resolveExamplesDir,
} from "../../scripts/did-examples-lib.mjs";
import {
  AUDIT_ESTIMATORS,
  auditExitCode,
  classifyTwfe,
  scoreCsBenchmark,
  scoreDesign,
  scoreEstimators,
  scoreHonest,
  scorePower,
  scoreTwfeSeverity,
  summarizeAudit,
} from "../../scripts/audit-results.mjs";

const SKILL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const R_SCRIPT = join(SKILL_ROOT, "scripts", "audit-skill-recipes.R");
const DEFAULT_OUTPUT_DIR = join(SKILL_ROOT, "validation-output");
const OUTPUT_DIR_ENV = "DID_SKILL_VALIDATION_OUTPUT_DIR";
const R_PATH_ENV = "R_PATH";
const MINUTE_MS = 60_000;
const DATASET_TIMEOUT_MS = 20 * MINUTE_MS;
const USAGE_EXIT_CODE = 2;
const SKILL_CELLS = Object.freeze(["s1", "s2", "s3", "s4", "s5"]);
const CELL_TITLES = Object.freeze({ s1: "Step 1 design", s2: "Step 2 TWFE", s3: "Step 3 estimators",
  s4: "Step 4 power", s5: "Step 5 HonestDiD" });

// ## Options

class UsageError extends Error {}

function parseArgs(argv, env) {
  const flags = { scenarios: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (flag === "-h" || flag === "--help") return { help: true };
    if (!["--examples-dir", "--output-dir", "--scenario"].includes(flag)) throw new UsageError(`unknown argument: ${argv[i]}`);
    const value = inline ?? argv[++i];
    if (!value || value.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    if (flag === "--scenario") flags.scenarios.push(...value.split(","));
    else flags[flag === "--examples-dir" ? "examplesDir" : "outputDir"] = value;
  }
  const unknown = flags.scenarios.filter((name) => !EXAMPLE_DATASET_ORDER.includes(name));
  if (unknown.length > 0) throw new UsageError(`unknown --scenario ${unknown.join(", ")}`);
  return {
    examplesDir: resolveExamplesDir({ cliValue: flags.examplesDir, env }),
    outputDir: resolve(flags.outputDir || env[OUTPUT_DIR_ENV] || DEFAULT_OUTPUT_DIR),
    rPath: env[R_PATH_ENV] || "Rscript",
    scenarios: flags.scenarios.length > 0
      ? EXAMPLE_DATASET_ORDER.filter((name) => flags.scenarios.includes(name)) : [...EXAMPLE_DATASET_ORDER],
  };
}

const USAGE = `Usage: node skill/scripts/audit-skill-recipes.mjs [options]

  --examples-dir PATH  DID Examples folder (default: $${EXAMPLES_DIR_ENV}, else validation-data/did-examples)
  --output-dir PATH    report folder (default: $${OUTPUT_DIR_ENV}, else skill/validation-output)
  --scenario NAME      run only NAME (repeatable or comma-separated): ${EXAMPLE_DATASET_ORDER.join(", ")}
  -h, --help           show this help

$${R_PATH_ENV} selects the Rscript executable. Each dataset runs in its own Rscript
process (limit ${DATASET_TIMEOUT_MS / MINUTE_MS} min). Exit status: 0 when every cell passes, 1 otherwise,
2 for usage errors. Reports are written even when the run fails part-way.`;

// ## Recipe runs

function readRecipeOutput(path, name) {
  if (!existsSync(path)) return { error: `R wrote no output (${path})` };
  try {
    const result = JSON.parse(readFileSync(path, "utf8"))?.results?.[name];
    return result ? { result } : { error: `R output has no results for ${name}` };
  } catch (error) {
    return { error: `cannot parse R output ${path}: ${error.message}` };
  }
}

function describeExit(proc, rPath) {
  if (proc.error?.code === "ETIMEDOUT" || proc.signal === "SIGTERM") {
    return `Rscript stopped after ${DATASET_TIMEOUT_MS / MINUTE_MS} min`;
  }
  if (proc.error) return `Rscript could not run (${rPath}): ${proc.error.message}`;
  if (proc.signal) return `Rscript killed by ${proc.signal}`;
  return proc.status === 0 ? null : `Rscript exited with status ${proc.status}`;
}

// One dataset in one Rscript process: { result, errors }.
function runRecipes(config, { tmpDir, rPath }) {
  const dir = join(tmpDir, config.name);
  mkdirSync(dir, { recursive: true });
  const configPath = join(dir, "config.json");
  const outputPath = join(dir, "recipes-output.json");
  writeFileSync(configPath, `${JSON.stringify({ datasets: [config] }, null, 2)}\n`);
  const proc = spawnSync(rPath, ["--vanilla", R_SCRIPT, configPath, outputPath], {
    stdio: ["ignore", "inherit", "inherit"],
    timeout: DATASET_TIMEOUT_MS,
  });
  if (proc.error?.code === "ENOENT") throw new Error(`Rscript not found: ${rPath} (set ${R_PATH_ENV})`);
  const { result = null, error: readError = null } = readRecipeOutput(outputPath, config.name);
  return { result, errors: [describeExit(proc, rPath), readError].filter(Boolean) };
}

// ## Scoring

const cell = (status, detail, extra = {}) => ({ status, detail, ...extra });
const fromScore = (score, extra = {}) => cell(score.status, score.detail, extra);
const blockError = (block, label) => `${label} failed: ${block?.error ?? "no result"}`;

function scoreStep1(step1, bench) {
  const cohorts = step1?.cohorts;
  if (!cohorts?.ok) return cell("FAIL", blockError(cohorts, "cohort summary"));
  const design = scoreDesign({ timing: cohorts.value.timing, neverTreated: cohorts.value.n_never_units }, bench);
  const plotOk = step1.panelview?.ok === true && step1.panelview.value?.plot_ok === true;
  return plotOk ? fromScore(design) : cell("FAIL", `${design.detail}; ${blockError(step1.panelview, "panelView")}`);
}

function scoreStep2(step2, bench) {
  const weights = step2?.weights?.ok ? step2.weights.value : null;
  const twfe = classifyTwfe({ baconPct: step2?.bacon?.value?.forbidden_pct ?? NaN, weights });
  const score = scoreTwfeSeverity(twfe.overall, bench.twfeSeverity);
  // Both diagnostics are part of the Step 2 recipe; either one failing fails the cell.
  const errors = [step2?.bacon, step2?.weights].filter((b) => !b?.ok).map((b) => b?.error ?? "missing");
  const detail = `bacon=${twfe.bacon} (${fmt(step2?.bacon?.value?.forbidden_pct)}% forbidden), weights=${twfe.weights}; ` +
    `${score.detail}${errors.length > 0 ? ` — errors: ${errors.join("; ")}` : ""}`;
  return cell(errors.length === 0 ? score.status : "FAIL", detail, { twfe });
}

function scoreStep3(name, step3, bench) {
  const attempts = AUDIT_ESTIMATORS.map((estimator) => ({ estimator, ok: step3?.[estimator]?.ok === true,
    att: step3?.[estimator]?.value?.att, error: step3?.[estimator]?.error }));
  const coverage = scoreEstimators(name, attempts);
  const cs = step3?.cs?.value ?? {};
  const csScore = scoreCsBenchmark({ att: cs.att, range: bench.csAttRange, ci: [cs.ci_lower, cs.ci_upper],
    coversZero: bench.csCiCoversZero });
  const summary = attempts.map((a) => `${a.estimator}=${fmt(a.att)} (${coverage.estimators[a.estimator].status})`);
  const ok = coverage.status === "PASS" && csScore.status === "PASS";
  return cell(ok ? "PASS" : "FAIL", `${summary.join("; ")}${csScore.status === "PASS" ? "" : ` — ${csScore.detail}`}`,
    { coverage, cs: { ...csScore, att: cs.att, ci: [cs.ci_lower, cs.ci_upper] } });
}

function scoreRecipeResult(name, result) {
  const bench = exampleBenchmark(name);
  if (!result || result.error) {
    const detail = result?.error ? `recipe run failed: ${result.error}` : "no recipe output";
    return Object.fromEntries(SKILL_CELLS.map((c) => [c, cell("FAIL", detail)]));
  }
  return {
    s1: scoreStep1(result.step1, bench),
    s2: scoreStep2(result.step2, bench),
    s3: scoreStep3(name, result.step3, bench),
    s4: result.step4?.ok ? fromScore(scorePower(result.step4.value.slopes)) : cell("FAIL", blockError(result.step4, "power")),
    s5: result.step5?.ok
      ? fromScore(scoreHonest(result.step5.value, { breakdownInGrid: bench.honestBreakdownInGrid }),
        { breakdown_M: result.step5.value.breakdown_M, censored: result.step5.value.breakdown_censored })
      : cell("FAIL", blockError(result.step5, "HonestDiD")),
  };
}

// ## Reporting

const escapeCell = (text) => String(text ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");

function renderMarkdown(run) {
  const rows = run.datasets.map((d) => `| ${d.name} | ${SKILL_CELLS.map((c) => d.cells[c]?.status ?? "MISSING").join(" | ")} |`);
  const tieOut = run.datasets.map((d) => {
    const bench = EXAMPLE_BENCHMARKS[d.name];
    const cs = d.cells.s3?.cs;
    return `| ${d.name} | ${d.cells.s2?.twfe?.overall ?? "n/a"} (${bench.twfeSeverity.join("/")}) | ${fmt(cs?.att)} | ` +
      `[${fmt(cs?.ci?.[0])}, ${fmt(cs?.ci?.[1])}] | ${bench.csAttRange ? `[${bench.csAttRange.join(", ")}]` : "finite"} | ` +
      `${bench.weightsVar ?? "none"} | ${fmt(d.cells.s5?.breakdown_M)}${d.cells.s5?.censored ? " (censored)" : ""} |`;
  });
  const details = run.datasets.flatMap((d) => [`## ${d.name}`, "",
    ...SKILL_CELLS.map((c) => `- ${CELL_TITLES[c]}: **${d.cells[c]?.status}** — ${escapeCell(d.cells[c]?.detail)}`),
    ...d.errors.map((e) => `- Execution: ${escapeCell(e)}`), ""]);
  const failures = run.outcome.failures.slice(0, 50).map((f) =>
    `- ${[f.kind, f.dataset, f.cell, f.status].filter(Boolean).join(" / ")}: ${escapeCell(f.detail)}`);
  return [
    "# did-analysis skill fallback recipe audit", "",
    `Generated: ${run.generatedAt}`, `Examples: \`${run.examplesDir}\``, `Prepared CSVs and R output: \`${run.tmpDir}\``, "",
    "## Matrix", "", `| Dataset | ${SKILL_CELLS.map((c) => CELL_TITLES[c]).join(" | ")} |`,
    `|---|${SKILL_CELLS.map(() => "---").join("|")}|`, ...rows, "",
    "## Benchmark tie-out", "",
    "CS ATT is `aggte(type = \"simple\")`; weights apply to every estimator except `staggered`.", "",
    "| Dataset | TWFE severity (expected) | CS ATT | CS CI | Expected | Weights | Honest breakdown_M |",
    "|---|---|---:|---|---|---|---:|", ...tieOut, "",
    ...details,
    "## Summary", "", `- Run status: ${run.status}`, ...(run.fatal ? [`- Fatal error: ${run.fatal}`] : []),
    `- Datasets audited: ${run.datasets.length} of ${run.requested.length}`,
    ...Object.entries(run.outcome.counts).filter(([, n]) => n > 0).map(([k, n]) => `- ${k}: ${n}`), "",
    ...(failures.length > 0 ? ["### Failures", "", ...failures, ""] : []),
    `Overall audit status: **${run.outcome.status}**`, "",
  ].join("\n");
}

function writeAtomic(path, text) {
  writeFileSync(`${path}.partial`, text);
  renameSync(`${path}.partial`, path);
}

function writeReports(run) {
  mkdirSync(run.outputDir, { recursive: true });
  const stem = join(run.outputDir, `audit-skill-recipes-${run.runId}`);
  writeAtomic(`${stem}.md`, renderMarkdown(run));
  writeAtomic(`${stem}.json`, `${JSON.stringify({
    generated_at: run.generatedAt, status: run.status, fatal_error: run.fatal, examples_dir: run.examplesDir,
    tmp_dir: run.tmpDir, r_path: run.rPath, requested: run.requested, settings: AUDIT_SETTINGS,
    benchmarks: Object.fromEntries(run.requested.map((n) => [n, EXAMPLE_BENCHMARKS[n]])),
    scored: Object.fromEntries(run.datasets.map((d) => [d.name, d.cells])),
    recipe_results: Object.fromEntries(run.datasets.map((d) => [d.name, d.result])),
    execution_errors: run.datasets.flatMap((d) => d.errors.map((e) => `${d.name}: ${e}`)),
    outcome: run.outcome,
  }, null, 2)}\n`);
  return { mdPath: `${stem}.md`, jsonPath: `${stem}.json` };
}

// ## Main

function finish(run, status, fatal = null) {
  const executionErrors = [...run.datasets.flatMap((d) => d.errors.map((e) => `${d.name}: ${e}`)),
    ...(fatal ? [fatal] : [])];
  const outcome = summarizeAudit({ rows: run.datasets.map((d) => ({ name: d.name, cells: d.cells })),
    datasetNames: run.requested, cellNames: SKILL_CELLS, executionErrors });
  return { ...run, status, fatal, outcome };
}

function auditAll(started, onProgress) {
  const configs = prepareSkillRecipeDatasets({ examplesDir: started.examplesDir, tmpDir: started.tmpDir,
    names: started.requested });
  let run = started;
  for (const config of configs) {
    console.log(`\n=== ${config.name} ===`);
    const { result, errors } = runRecipes(config, run);
    const dataset = { name: config.name, result, errors, cells: scoreRecipeResult(config.name, result) };
    SKILL_CELLS.forEach((c) => console.log(`  [${dataset.cells[c].status.padEnd(4)}] ${CELL_TITLES[c]}: ${dataset.cells[c].detail}`));
    run = { ...run, datasets: [...run.datasets, dataset] };
    onProgress(run);
    writeReports(finish(run, "running"));
  }
  return run;
}

function main(argv = process.argv.slice(2), env = process.env) {
  let options;
  try {
    options = parseArgs(argv, env);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`${error.message}\n\n${USAGE}`);
    return USAGE_EXIT_CODE;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const generatedAt = new Date().toISOString();
  const runId = generatedAt.replace(/[:.]/g, "-");
  let latest = { ...options, generatedAt, runId, requested: options.scenarios, datasets: [], status: "running",
    fatal: null, tmpDir: join(tmpdir(), `did-skill-audit-${runId}`) };
  let run;
  try {
    run = finish(auditAll(latest, (next) => { latest = next; }), "complete");
  } catch (error) {
    const message = error instanceof ExampleDataError ? error.message : `${error.name}: ${error.message}`;
    console.error(`\nFAIL: ${message}`);
    run = finish(latest, "aborted", message);
  }
  const paths = writeReports(run);
  console.log(`\nMarkdown: ${paths.mdPath}\nJSON:     ${paths.jsonPath}\nOverall: ${run.outcome.status}`);
  return auditExitCode(run.outcome);
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`FAIL: ${error.stack ?? error.message}`);
  process.exitCode = 1;
}
