// Command line and run loop shared by audit-mcp-matrix.mjs and
// validate-real-examples.mjs. Both run the same checks on the same
// estimands; they differ only in report title and file prefix.
//
// ## Contents
// - [Options](#options)
// - [Run](#run)
// - [Entry point](#entry-point)

import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_EXAMPLES_DIR,
  EXAMPLES_DIR_ENV,
  EXAMPLE_DATASET_ORDER,
  ExampleDataError,
  prepareDidExampleDatasets,
  resolveExamplesDir,
} from "../../../scripts/did-examples-lib.mjs";
import { auditExitCode, summarizeAudit } from "../../../scripts/audit-results.mjs";
import { startMcpClient } from "./mcp-client.mjs";
import { AUDIT_TOOLS, auditDataset } from "./audit-steps.mjs";
import { writeReports } from "./audit-report.mjs";

export const MCP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_SERVER = join(MCP_ROOT, "dist", "index.js");
export const DEFAULT_OUTPUT_DIR = join(MCP_ROOT, "validation-output");
export const SERVER_ENV = "DID_MCP_SERVER";
export const OUTPUT_DIR_ENV = "DID_MCP_VALIDATION_OUTPUT_DIR";
export const USAGE_EXIT_CODE = 2;

// ## Options

export class UsageError extends Error {}

const VALUE_FLAGS = Object.freeze({
  "--examples-dir": "examplesDir",
  "--output-dir": "outputDir",
  "--server": "server",
  "--scenario": "scenarios",
});

function collectFlags(argv) {
  const flags = { scenarios: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (flag === "--help" || flag === "-h") return { ...flags, help: true };
    const key = VALUE_FLAGS[flag];
    if (!key) throw new UsageError(`unknown argument: ${argv[i]}`);
    const value = inline ?? argv[++i];
    if (value === undefined || value === "" || value.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    flags[key] = key === "scenarios" ? [...flags.scenarios, ...value.split(",")] : value;
  }
  return flags;
}

export function parseAuditArgs(argv, env = process.env) {
  const flags = collectFlags(argv);
  const unknown = flags.scenarios.filter((name) => !EXAMPLE_DATASET_ORDER.includes(name));
  if (unknown.length > 0) {
    throw new UsageError(`unknown --scenario ${unknown.join(", ")}; choose from ${EXAMPLE_DATASET_ORDER.join(", ")}`);
  }
  return {
    help: Boolean(flags.help),
    examplesDir: resolveExamplesDir({ cliValue: flags.examplesDir, env }),
    outputDir: resolve(flags.outputDir || env[OUTPUT_DIR_ENV] || DEFAULT_OUTPUT_DIR),
    server: resolve(flags.server || env[SERVER_ENV] || DEFAULT_SERVER),
    scenarios: flags.scenarios.length > 0
      ? EXAMPLE_DATASET_ORDER.filter((name) => flags.scenarios.includes(name)) : [...EXAMPLE_DATASET_ORDER],
  };
}

export function usage(script) {
  return `Usage: node scripts/${script} [options]

Runs all 16 did_* tools on each DID Examples dataset and scores them against
the shared benchmark table (scripts/did-examples-lib.mjs).

  --examples-dir PATH  DID Examples folder (default: $${EXAMPLES_DIR_ENV}, else
                       ${DEFAULT_EXAMPLES_DIR})
  --output-dir PATH    report folder (default: $${OUTPUT_DIR_ENV}, else ${DEFAULT_OUTPUT_DIR})
  --server PATH        built server entry point (default: $${SERVER_ENV}, else ${DEFAULT_SERVER})
  --scenario NAME      run only NAME (repeatable or comma-separated): ${EXAMPLE_DATASET_ORDER.join(", ")}
  -h, --help           show this help

Exit status: 0 when every cell passes, 1 otherwise, 2 for usage errors.
Reports are written even when the run fails part-way.`;
}

// ## Run

function newRun(options, profile) {
  const generatedAt = new Date().toISOString();
  const runId = generatedAt.replace(/[:.]/g, "-");
  return {
    title: profile.title,
    reportPrefix: profile.reportPrefix,
    runId,
    generatedAt,
    examplesDir: options.examplesDir,
    outputDir: options.outputDir,
    server: options.server,
    tmpDir: join(tmpdir(), `${profile.reportPrefix}-${runId}`),
    requested: options.scenarios,
    results: [],
    status: "running",
    fatal: null,
  };
}

function finish(run, status, fatal = null) {
  const executionErrors = fatal ? [fatal] : [];
  const outcome = summarizeAudit({ rows: run.results, datasetNames: run.requested, cellNames: AUDIT_TOOLS,
    executionErrors });
  return { ...run, status, fatal, outcome };
}

async function auditAll(run, { log, clientOptions, onProgress }) {
  if (!existsSync(run.server)) {
    throw new Error(`missing built server: ${run.server}. Run \`npm run build\` in mcp/ first.`);
  }
  const prepared = prepareDidExampleDatasets({ examplesDir: run.examplesDir, tmpDir: run.tmpDir,
    names: run.requested });
  let current = run;
  for (const dataset of prepared) {
    log(`\n=== ${dataset.name} ===`);
    const startClient = (name) => startMcpClient({ serverPath: current.server, name: `audit-${name}`,
      echoStderr: Boolean(process.env.DID_MCP_VERBOSE), ...clientOptions });
    const result = await auditDataset({ prepared: dataset, startClient, log });
    current = { ...current, results: [...current.results, result] };
    onProgress(current);
    writeReports(finish(current, "running"));
    if (result.preflightProblems) {
      throw new Error(`argument preflight failed: ${result.preflightProblems.join("; ")}`);
    }
  }
  return current;
}

// Runs the audit and always writes reports. Returns { run, paths, exitCode }.
export async function runAudit(options, profile, { log = console.log, clientOptions = {} } = {}) {
  let latest = newRun(options, profile);
  const onProgress = (run) => { latest = run; };
  let run;
  try {
    run = finish(await auditAll(latest, { log, clientOptions, onProgress }), "complete");
  } catch (error) {
    const message = error instanceof ExampleDataError ? error.message : `${error.name}: ${error.message}`;
    run = finish(latest, "aborted", message);
    log(`\nFAIL: ${message}`);
  }
  const paths = writeReports(run);
  log(`\nMarkdown: ${paths.mdPath}\nJSON:     ${paths.jsonPath}\nOverall: ${run.outcome.status}`);
  return { run, paths, exitCode: auditExitCode(run.outcome) };
}

// ## Entry point

export async function main(profile, argv = process.argv.slice(2), env = process.env) {
  let options;
  try {
    options = parseAuditArgs(argv, env);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`${error.message}\n\n${usage(profile.script)}`);
    return USAGE_EXIT_CODE;
  }
  if (options.help) {
    console.log(usage(profile.script));
    return 0;
  }
  return (await runAudit(options, profile)).exitCode;
}
