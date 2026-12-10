import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { AUDIT_SETTINGS, EXAMPLE_DATASET_ORDER } from "./did-examples-lib.mjs";
import { writeSyntheticExamples } from "./fixtures/did-examples-synthetic.mjs";
import { parseAuditArgs, runAudit } from "../mcp/scripts/lib/audit-cli.mjs";
import { AUDIT_TOOLS } from "../mcp/scripts/lib/audit-steps.mjs";

// ## Contents
// - [Harness](#harness)
// - [Options](#options)
// - [Full runs against the fake server](#full-runs-against-the-fake-server)
// - [Failures still write reports](#failures-still-write-reports)

const FAKE_SERVER = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
const MATRIX_SCRIPT = fileURLToPath(new URL("../mcp/scripts/audit-mcp-matrix.mjs", import.meta.url));
const PROFILE = { script: "audit-mcp-matrix.mjs", title: "test audit", reportPrefix: "audit-test" };

// ## Harness

async function audit({ mode = "", scenarios = EXAMPLE_DATASET_ORDER, withData = true, server = FAKE_SERVER } = {}) {
  const root = mkdtempSync(join(tmpdir(), "mcp audit "));
  const examplesDir = join(root, "examples");
  mkdirSync(examplesDir, { recursive: true });
  if (withData) writeSyntheticExamples(examplesDir);
  const callLog = join(root, "calls.jsonl");
  const options = { examplesDir, outputDir: join(root, "out"), server, scenarios: [...scenarios] };
  const env = { FAKE_MCP_MODE: mode, FAKE_MCP_CALL_LOG: callLog, FAKE_MCP_OUT_DIR: join(root, "server") };
  try {
    const { run, paths, exitCode } = await runAudit(options, PROFILE, { log: () => {}, clientOptions: { env } });
    const report = JSON.parse(readFileSync(paths.jsonPath, "utf8"));
    const markdown = readFileSync(paths.mdPath, "utf8");
    let calls = [];
    try {
      calls = readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch { /* no calls reached the server */ }
    return { run, report, markdown, exitCode, calls, outputs: readdirSync(options.outputDir) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const cellsOf = (report, name) => report.results.find((r) => r.name === name).cells;

// ## Options

test("audit options: flags beat environment, scenarios are validated, defaults are repo-relative", () => {
  const env = { DID_EXAMPLES_DIR: "/env/examples", DID_MCP_SERVER: "/env/server.js" };
  const opts = parseAuditArgs(["--examples-dir", "/cli/examples", "--scenario", "bank-deregulation,divorce-laws"], env);
  assert.equal(opts.examplesDir, "/cli/examples");
  assert.equal(opts.server, "/env/server.js");
  assert.deepEqual(opts.scenarios, ["divorce-laws", "bank-deregulation"]);
  assert.equal(parseAuditArgs(["--examples-dir=/x"], {}).examplesDir, "/x");
  assert.equal(parseAuditArgs([], env).examplesDir, "/env/examples");
  assert.throws(() => parseAuditArgs(["--scenario", "nope"], {}), /unknown --scenario nope/);
  assert.throws(() => parseAuditArgs(["--examples-dir"], {}), /needs a value/);
  assert.throws(() => parseAuditArgs(["--target-power"], {}), /unknown argument/);
  assert.equal(parseAuditArgs(["-h"], {}).help, true);
});

test("the CLI exits 2 on a usage error and 0 for --help", () => {
  assert.equal(spawnSync(process.execPath, [MATRIX_SCRIPT, "--bogus"], { encoding: "utf8" }).status, 2);
  const help = spawnSync(process.execPath, [MATRIX_SCRIPT, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--examples-dir PATH/);
});

// ## Full runs against the fake server

test("a clean run passes every tool on all six datasets with the shared estimand settings", async () => {
  const { report, exitCode, calls, markdown } = await audit();
  assert.equal(exitCode, 0, JSON.stringify(report.outcome.failures.slice(0, 3)));
  assert.equal(report.status, "complete");
  assert.equal(report.outcome.counts.PASS, 6 * AUDIT_TOOLS.length);
  assert.match(markdown, /Overall audit status: \*\*PASS\*\*/);

  const estimates = calls.filter((c) => c.name === "did_estimate");
  assert.equal(estimates.length, 6 * 5);
  const cs = estimates.filter((c) => c.args.estimator === "cs");
  assert.ok(cs.every((c) => c.args.base_period === "universal" && c.args.bstrap === false));
  assert.deepEqual(cs.map((c) => c.args.weights_var ?? null), ["W", "pop_weight", null, "stpop", null, null]);
  assert.deepEqual(cs.map((c) => c.args.control_group),
    ["notyettreated", "notyettreated", "nevertreated", "notyettreated", "nevertreated", "notyettreated"]);
  assert.ok(estimates.filter((c) => c.args.estimator === "staggered").every((c) => !("weights_var" in c.args)));
  assert.ok(estimates.filter((c) => c.args.estimator === "sa").slice(0, 1).every((c) => c.args.weights_var === "W"));
  const power = calls.filter((c) => c.name === "did_power_analysis");
  assert.ok(power.every((c) => JSON.stringify(c.args.target_powers) === "[0.5,0.8]" && !("alpha" in c.args)));
  const honest = calls.filter((c) => c.name === "did_honest_sensitivity");
  assert.ok(honest.every((c) => c.args.target === "post_average" &&
    JSON.stringify(c.args.Mbarvec) === JSON.stringify(AUDIT_SETTINGS.honestMbarGrid)));
  assert.equal(calls.find((c) => c.name === "did_drdid").args.weights_var, "W");
});

test("--scenario limits the run and a failed benchmark fails the estimate cell", async () => {
  const { report, exitCode } = await audit({ mode: "bad-ci=medicaid-insurance", scenarios: ["medicaid-insurance"] });
  assert.equal(exitCode, 1);
  assert.deepEqual(report.results.map((r) => r.name), ["medicaid-insurance"]);
  const estimate = cellsOf(report, "medicaid-insurance").did_estimate;
  assert.equal(estimate.status, "FAIL");
  assert.match(estimate.detail, /covers_zero must be false/);
  assert.equal(report.outcome.counts.PASS, AUDIT_TOOLS.length - 1);
});

// ## Failures still write reports

test("missing data aborts before starting a server and the report lists the expected files", async () => {
  const { report, exitCode, calls, markdown } = await audit({ withData: false });
  assert.equal(exitCode, 1);
  assert.equal(report.status, "aborted");
  assert.match(report.fatal_error, /medicaid-insurance\/ehec_data\.csv/);
  assert.match(report.fatal_error, /--examples-dir PATH/);
  assert.equal(calls.length, 0);
  assert.match(markdown, /Fatal error/);
  assert.equal(report.outcome.status, "FAIL");
});

test("a missing built server aborts with a build hint and still writes reports", async () => {
  const { report, exitCode, outputs } = await audit({ server: join(tmpdir(), "missing-server.js") });
  assert.equal(exitCode, 1);
  assert.match(report.fatal_error, /npm run build/);
  assert.equal(outputs.length, 2);
});

test("a server that dies at startup fails every cell with its exit status", async () => {
  const { report, exitCode } = await audit({ mode: "crash-at-start", scenarios: ["divorce-laws", "bank-deregulation"] });
  assert.equal(exitCode, 1);
  assert.equal(report.status, "complete");
  assert.equal(report.results.length, 2);
  for (const result of report.results) {
    assert.match(result.startupError, /code 4/);
    assert.ok(AUDIT_TOOLS.every((t) => result.cells[t].status === "FAIL"));
  }
});

test("a crash mid-run keeps earlier cells, fails the rest promptly and moves on to the next dataset", async () => {
  const started = Date.now();
  const { report, exitCode, markdown } = await audit({ mode: "crash-on=did_power_analysis",
    scenarios: ["medicaid-insurance", "teacher-bargaining"] });
  assert.ok(Date.now() - started < 30_000);
  assert.equal(exitCode, 1);
  assert.equal(report.results.length, 2);
  for (const result of report.results) {
    assert.equal(result.cells.did_extract_event_study.status, "PASS");
    assert.match(result.cells.did_power_analysis.detail, /exited with code 3/);
    for (const tool of ["did_honest_sensitivity", "did_plot", "did_drdid", "did_report", "did_export_replay"]) {
      assert.equal(result.cells[tool].status, "FAIL", tool);
    }
  }
  assert.match(markdown, /crash-on did_power_analysis/);
});

test("an argument the server does not declare stops the run before any tool call", async () => {
  const { report, exitCode, calls } = await audit({ mode: "drop-arg=did_estimate.base_period" });
  assert.equal(exitCode, 1);
  assert.equal(report.status, "aborted");
  assert.equal(report.results.length, 1);
  assert.match(report.fatal_error, /did_estimate: unknown argument 'base_period'/);
  assert.equal(calls.length, 0);
});
