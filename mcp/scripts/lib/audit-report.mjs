// Markdown and JSON reports for the MCP audits. Reports are rewritten after
// every dataset and once more at the end, so a crash or an early failure
// still leaves a report with everything collected so far.
//
// ## Contents
// - [Warnings](#warnings)
// - [Markdown](#markdown)
// - [Files](#files)

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AUDIT_SETTINGS, EXAMPLE_BENCHMARKS, fmt } from "../../../scripts/did-examples-lib.mjs";
import { AUDIT_TOOLS } from "./audit-steps.mjs";

const MAX_WARNINGS_PER_DATASET = 30;
const WARNING_KEY_CHARS = 200;
const WARNING_TEXT_CHARS = 300;

// ## Warnings

// Known data-design warnings; everything else is surfaced for review.
export const EXPECTED_WARNING_PATTERNS = Object.freeze([
  /small groups/i,
  /single cross-sectional unit/i,
  /drop (this|these) cohort/i,
  /clustering the standard errors requires using the bootstrap/i,
  /Not returning pre-test Wald statistic due to singular covariance matrix/i,
  /not positive semi-definite and was 'fixed'/i,
  /T\/cohort ratio .* SA may be rank-deficient/i,
  /var_conservative is less than adjustmentFactor/i,
  /trimmed event study/i,
  /CI is open at one of the endpoints/i,
  /treated as not excluding zero/i,
]);

export const ESCALATED_WARNING_PATTERNS = Object.freeze([
  /\bNA[ _-]?breakdown\b/i,
  /\bNaN\b/i,
  /\bdeprecated\b/i,
  /\bfailed\b/i,
  /\berror\b/i,
  /nonconformable/i,
  /dimension mismatch/i,
]);

export function classifyWarning(message) {
  if (EXPECTED_WARNING_PATTERNS.some((pattern) => pattern.test(message))) return "expected";
  if (ESCALATED_WARNING_PATTERNS.some((pattern) => pattern.test(message))) return "escalated";
  return "review";
}

function dedupe(items, keyOf) {
  const counts = items.reduce((map, item) => {
    const key = keyOf(item);
    const prev = map.get(key);
    return new Map(map).set(key, { ...item, count: (prev?.count ?? 0) + 1 });
  }, new Map());
  return [...counts.values()].sort((a, b) => b.count - a.count);
}

function datasetWarnings(result) {
  return AUDIT_TOOLS.flatMap((tool) => (result.cells[tool]?.warnings ?? []).map((w) => ({ tool, ...w })));
}

// ## Markdown

const escapeCell = (text) => String(text ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const statusMark = (cell) => (cell ? cell.status : "MISSING");

function matrixSection(results) {
  const header = ["Dataset", ...AUDIT_TOOLS.map((t) => t.replace(/^did_/, ""))];
  return [
    "## Matrix",
    "",
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...results.map((r) => `| ${[r.title, ...AUDIT_TOOLS.map((t) => statusMark(r.cells[t]))].join(" | ")} |`),
    "",
  ];
}

function benchmarkSection(results) {
  const rows = results.map((r) => {
    const bench = EXAMPLE_BENCHMARKS[r.name];
    const cs = r.cells.did_estimate?.benchmark?.attempts?.find((a) => a.estimator === "cs");
    const ci = r.cells.did_estimate?.benchmark?.cs?.ci ?? [];
    const honest = r.cells.did_honest_sensitivity?.benchmark;
    const range = bench.csAttRange ? `[${bench.csAttRange.join(", ")}]` : "finite";
    const breakdown = honest ? `${fmt(honest.breakdown_M)}${honest.breakdown_censored ? " (censored)" : ""}` : "n/a";
    return `| ${r.title} | ${r.cells.did_diagnose_twfe?.benchmark?.severity ?? "n/a"} ` +
      `(${bench.twfeSeverity.join("/")}) | ${fmt(cs?.att)} | [${fmt(ci[0])}, ${fmt(ci[1])}] | ${range} | ` +
      `${bench.weightsVar ?? "none"} | ${breakdown} |`;
  });
  return [
    "## Benchmark tie-out",
    "",
    "CS ATT is `aggte(type = \"simple\")`; weights apply to every estimator except `staggered`.",
    "",
    "| Dataset | TWFE severity (expected) | CS ATT | CS CI | Expected | Weights | Honest breakdown_M |",
    "|---|---|---:|---|---|---|---:|",
    ...rows,
    "",
  ];
}

function datasetSection(result) {
  const errors = AUDIT_TOOLS.flatMap((t) => (result.cells[t]?.errors ?? []).map((e) => `- \`${t}\`: ${e}`));
  const warnings = dedupe(datasetWarnings(result),
    (w) => `${w.tool}::${w.src}::${w.message.slice(0, WARNING_KEY_CHARS)}`);
  const shown = warnings.slice(0, MAX_WARNINGS_PER_DATASET).map((w) =>
    `- \`${w.tool}\` (${w.src}, x${w.count}): ${w.message.slice(0, WARNING_TEXT_CHARS)}`);
  return [
    `## ${result.title}`,
    "",
    `Source: \`${result.source}\``,
    `Prepared: \`${result.preparedCsv}\``,
    `Expected: ${result.expected}`,
    ...(result.startupError ? ["", `**Server startup failed:** ${result.startupError}`] : []),
    "",
    "| Tool | Status | Elapsed (ms) | Detail |",
    "|---|---|---:|---|",
    ...AUDIT_TOOLS.map((t) => {
      const c = result.cells[t];
      return `| \`${t}\` | ${statusMark(c)} | ${c?.elapsed_ms ?? 0} | ${escapeCell(c?.detail)} |`;
    }),
    "",
    ...(errors.length > 0 ? ["### Errors", "", ...errors, ""] : []),
    ...(shown.length > 0 ? ["### Warnings", "", ...shown,
      ...(warnings.length > shown.length ? [`- ... ${warnings.length - shown.length} more omitted`] : []), ""] : []),
  ];
}

function warningBuckets(results) {
  const all = results.flatMap((r) => datasetWarnings(r).map((w) => ({ dataset: r.title, ...w })));
  return ["expected", "review", "escalated"].flatMap((kind) => {
    const items = dedupe(all.filter((w) => classifyWarning(w.message) === kind),
      (w) => `${w.dataset}::${w.tool}::${w.message.slice(0, WARNING_KEY_CHARS)}`);
    const title = { expected: "Expected data-design warnings", review: "Warnings to review",
      escalated: "Escalated warnings" }[kind];
    return items.length === 0 ? [] : [`## ${title}`, "",
      ...items.map((w) => `- **${w.dataset}** / \`${w.tool}\` (x${w.count}): ${w.message.slice(0, 400)}`), ""];
  });
}

function summarySection(run) {
  const { outcome } = run;
  const failures = outcome.failures.slice(0, 50).map((f) =>
    `- ${[f.kind, f.dataset, f.cell, f.status].filter(Boolean).join(" / ")}: ${escapeCell(f.detail)}`);
  return [
    "## Summary",
    "",
    `- Run status: ${run.status}`,
    ...(run.fatal ? [`- Fatal error: ${run.fatal}`] : []),
    `- Datasets audited: ${run.results.length} of ${run.requested.length}`,
    ...Object.entries(outcome.counts).filter(([, n]) => n > 0).map(([k, n]) => `- ${k}: ${n}`),
    "",
    ...(failures.length > 0 ? ["### Failures", "", ...failures, ""] : []),
    `Overall audit status: **${outcome.status}**`,
    "",
  ];
}

export function renderMarkdown(run) {
  return [
    `# ${run.title}`,
    "",
    `Generated: ${run.generatedAt}`,
    `Examples: \`${run.examplesDir}\``,
    `Server: \`${run.server}\``,
    `Prepared CSVs: \`${run.tmpDir}\``,
    "",
    ...matrixSection(run.results),
    ...benchmarkSection(run.results),
    ...run.results.flatMap(datasetSection),
    ...warningBuckets(run.results),
    ...summarySection(run),
  ].join("\n");
}

// ## Files

function writeAtomic(path, text) {
  const partial = `${path}.partial`;
  writeFileSync(partial, text);
  renameSync(partial, path);
}

export function writeReports(run) {
  mkdirSync(run.outputDir, { recursive: true });
  const stem = join(run.outputDir, `${run.reportPrefix}-${run.runId}`);
  const paths = { mdPath: `${stem}.md`, jsonPath: `${stem}.json` };
  writeAtomic(paths.mdPath, renderMarkdown(run));
  writeAtomic(paths.jsonPath, `${JSON.stringify({
    generated_at: run.generatedAt,
    status: run.status,
    fatal_error: run.fatal,
    examples_dir: run.examplesDir,
    server: run.server,
    tmp_dir: run.tmpDir,
    requested: run.requested,
    settings: AUDIT_SETTINGS,
    benchmarks: Object.fromEntries(run.requested.map((name) => [name, EXAMPLE_BENCHMARKS[name]])),
    results: run.results,
    outcome: run.outcome,
  }, null, 2)}\n`);
  return paths;
}
