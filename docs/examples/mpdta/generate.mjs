#!/usr/bin/env node
// ## Contents
// - [Setup](#setup)
// - [Run the five steps](#run-the-five-steps)
// - [Write the example](#write-the-example)
//
// Regenerates docs/examples/mpdta/: runs the README quick-start analysis of
// did::mpdta through the did-mcp server and saves the report, the figures and
// the key numbers. Every number in the generated README.md comes from a tool
// result. Usage, from the repo root after `cd mcp && npm ci && npm run build`:
//   node docs/examples/mpdta/generate.mjs
// DID_MCP_SERVER points at another server build (default: mcp/dist/index.js).

// ## Setup
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startMcpClient } from "../../../mcp/scripts/lib/mcp-client.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..", "..");
const SERVER = process.env.DID_MCP_SERVER || join(ROOT, "mcp", "dist", "index.js");
const DATA = join(ROOT, "mcp", "test", "fixtures", "mpdta.csv");
const SEED = 20231;
const ESTIMATORS = ["cs", "sa", "bjs", "did2s", "staggered"];
const ESTIMATOR_NAMES = {
  cs: "Callaway–Sant'Anna", sa: "Sun–Abraham", bjs: "Imputation (Borusyak–Jaravel–Spiess)",
  did2s: "Two-stage DiD (Gardner)", staggered: "Roth–Sant'Anna (staggered)",
};
const VERSION_PACKAGES = ["did", "fixest", "didimputation", "did2s", "staggered",
  "bacondecomp", "TwoWayFEWeights", "pretrends", "HonestDiD"];
const REQUEST_TIMEOUT_MS = 900_000;

const num = (x, digits = 4) => (Number.isFinite(x) ? x.toFixed(digits) : "NA");
const pct = (x) => `${num(x, 1)}%`;
const ci = (lb, ub) => `[${num(lb)}, ${num(ub)}]`;
// "2004, 2006 or 2007"
const orList = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}`);

// ## Run the five steps
async function runAnalysis(client) {
  const call = (name, args) => client.callTool(name, args);
  const ping = await call("did_ping", {});
  const panel = await call("did_load_panel", { path: DATA, id_var: "countyreal", time_var: "year",
    treat_timing_var: "first.treat", outcome_var: "lemp" });
  const check = await call("did_check_panel", { panel_id: panel.handle });
  const profile = await call("did_profile_design", { panel_id: panel.handle });
  const rollout = await call("did_plot_rollout", { panel_id: panel.handle, plot_type: "rollout" });
  const twfe = await call("did_diagnose_twfe", { panel_id: panel.handle });
  const compare = await call("did_compare_estimators", { panel_id: panel.handle,
    estimators: ESTIMATORS, seed: SEED });
  const eventStudy = await call("did_extract_event_study", { estimate_id: compare.envelopes.cs.handle });
  const power = await call("did_power_analysis", { event_study_id: eventStudy.handle,
    target_powers: [0.5, 0.8] });
  const honest = await call("did_honest_sensitivity", { event_study_id: eventStudy.handle,
    method: "relative_magnitudes", target: "post_average" });
  const esPlot = await call("did_plot", { source_id: eventStudy.handle,
    title: "Callaway–Sant'Anna event study, mpdta" });
  const honestPlot = await call("did_plot", { source_id: honest.handle,
    title: "HonestDiD relative magnitudes: average post-period effect" });
  const report = await call("did_report", {});
  return { ping, check, profile, rollout, twfe, compare, eventStudy, power, honest, esPlot, honestPlot, report };
}

// ## Write the example
function versions(ping) {
  const pkgs = ping.bridge.package_provenance?.packages ?? [];
  const byName = Object.fromEntries(pkgs.map((p) => [p.name, p.version]));
  return { R: ping.bridge.r_version, ...Object.fromEntries(VERSION_PACKAGES.map((n) => [n, byName[n] ?? "not installed"])) };
}

function results(run) {
  const { profile, twfe, compare, eventStudy, power, honest } = run;
  return {
    seed: SEED,
    versions: versions(run.ping),
    design: { route: profile.route, cohorts: profile.cohort_dates, units: profile.n_units,
      periods: profile.n_periods, everTreated: profile.ever_treated, neverTreated: profile.never_treated,
      balanced: profile.is_balanced, checksPassed: run.check.overall_ok },
    twfe: { severity: twfe.overall_severity, beta: twfe.weights?.beta, bacon: twfe.bacon,
      weights: twfe.weights, recommendation: twfe.recommendation },
    estimates: Object.fromEntries(ESTIMATORS.map((e) => [e, compare.envelopes[e]?.overall ?? null])),
    estimatorErrors: compare.errors,
    eventStudy: compare.envelopes.cs.event_study,
    eventStudyBasePeriod: compare.envelopes.cs.metadata.base_period,
    eventStudyBands: compare.envelopes.cs.metadata.ci_type,
    eventStudyCovariance: eventStudy.vcov_source,
    power: { referencePeriod: power.reference_period, detectableSlopes: power.detectable_slopes },
    sensitivity: { target: honest.target_label, original: honest.original, robust: honest.robust,
      breakdownM: honest.breakdown_M, breakdownCensored: honest.breakdown_censored,
      significantOriginal: honest.significant_original },
  };
}

function readme(r) {
  const d = r.design, w = r.twfe.weights, b = r.twfe.bacon, s = r.sensitivity;
  const slope = (p) => num(r.power.detectableSlopes.find((x) => x.target_power === p)?.slope);
  const estimateRows = ESTIMATORS.filter((e) => r.estimates[e]).map((e) => {
    const o = r.estimates[e];
    return `| ${ESTIMATOR_NAMES[e]} | ${num(o.att)} | ${num(o.se)} | ${ci(o.ci_lower, o.ci_upper)} |`;
  });
  const eventRows = r.eventStudy.map((row) => row.is_reference
    ? `| ${row.event_time} | 0 (reference) | | |`
    : `| ${row.event_time} | ${num(row.estimate)} | ${num(row.se)} | ${ci(row.ci_lower, row.ci_upper)} |`);
  const robustRows = s.robust.map((row) => `| ${row.Mbar} | ${ci(row.lb, row.ub)} |`);
  // Rounded down: the robust interval excludes zero at every M̄ up to the breakdown value.
  const floored = num(Math.floor(s.breakdownM * 1000) / 1000, 3);
  const breakdown = s.breakdownCensored ? `at least ${floored}` : floored;
  const bootstrapped = r.eventStudyBands === "uniform";
  const versionLine = Object.entries(r.versions).map(([k, v]) => `${k} ${v}`).join(", ");
  return `# Example: the quick-start analysis of \`mpdta\`

This folder holds the output of the [README quick start](../../../README.md#quick-start): the
five-step analysis of \`did::mpdta\` run through the \`did-mcp\` tools. It is regenerated by
[\`generate.mjs\`](generate.mjs); every number below comes from a tool result.

**Data.** ${d.units} US counties observed over ${d.periods} years; the outcome is log teen
employment (\`lemp\`). ${d.everTreated} counties are first treated in ${orList(d.cohorts)};
${d.neverTreated} are never treated. The panel is ${d.balanced ? "balanced" : "unbalanced"}, and the
panel checks ${d.checksPassed ? "found no problems" : "flagged problems"}.

## 1. Design

Route: **${d.route}** — ${d.cohorts.length} treatment cohorts and ${d.neverTreated > 0
  ? "a never-treated comparison group" : "no never-treated units"}.

![Treatment rollout](rollout.png)

## 2. TWFE diagnostics

- Goodman-Bacon decomposition: forbidden comparisons (later- vs earlier-treated units) carry
  ${pct(b.forbidden_weight_pct)} of the TWFE weight (${b.severity}).
- TwoWayFEWeights: ${w.n_negative} of ${w.n_positive + w.n_negative} treated cells get negative weights
  (${pct(w.negative_cell_share_pct)}), summing to ${num(-w.negative_weight_sum)}; σ_fe/|β| = ${num(w.sensitivity_ratio, 2)} (${w.severity}).
- Overall severity: **${r.twfe.severity}**. TWFE coefficient β = ${num(r.twfe.beta)}.

## 3. Robust estimates

Static overall ATT from each estimator (seed ${r.seed}):

| Estimator | ATT | SE | 95% CI |
|---|---:|---:|---|
${estimateRows.join("\n")}

Callaway–Sant'Anna event study (${r.eventStudyBasePeriod} base period; ${bootstrapped
  ? `multiplier-bootstrap standard errors, seed ${r.seed}` : "analytic standard errors"}; ${r.eventStudyBands} 95% bands):

| Event time | Estimate | SE | 95% band |
|---:|---:|---:|---|
${eventRows.join("\n")}

![Event study](event-study.png)

The figure shows pointwise 95% intervals, estimate ± 1.96 SE, with standard errors from the
${r.eventStudyCovariance === "influence_function" ? "influence-function covariance" : `${r.eventStudyCovariance} covariance`} that Steps 4 and 5 use. The table's ${bootstrapped
  ? "standard errors come from the bootstrap and its bands are uniform over event times"
  : `bands are ${r.eventStudyBands}`}, so the two sets of intervals differ.

## 4. Pre-trend power

With the reference period at ${r.power.referencePeriod}, the pre-test would detect a linear
pre-trend of slope ${slope(0.5)} per year with 50% power and ${slope(0.8)} with 80% power.

## 5. HonestDiD sensitivity

Target: the ${s.target}. Original 95% CI: ${ci(s.original.lb, s.original.ub)}.

| M̄ | Robust 95% CI |
|---:|---|
${robustRows.join("\n")}

Breakdown M̄ = **${breakdown}** (rounded down): the largest M̄ whose robust interval excludes zero. The
interval for the ${s.target} excludes zero as long as each post-treatment change in the
violation of parallel trends, from one period to the next, is at most ${breakdown} times the
largest such change before treatment.

![HonestDiD sensitivity](honestdid.png)

## Files

- [\`report.md\`](report.md) — the \`did_report\` narrative for the session.
- [\`results.json\`](results.json) — the numbers above.
- \`rollout.png\`, \`event-study.png\`, \`honestdid.png\` — the figures.

Generated ${new Date().toLocaleDateString("en-CA")} with ${versionLine}.
`;
}

// GitHub heading anchor: lower case, punctuation dropped, each space a hyphen.
const anchor = (heading) => heading.toLowerCase().trim()
  .replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

// Long Markdown files in this repository open with a Contents list (AGENTS.md).
function withContents(report) {
  const headings = report.split("\n").filter((line) => line.startsWith("## "))
    .map((line) => line.slice(3));
  const contents = ["## Contents", "", ...headings.map((h) => `- [${h}](#${anchor(h)})`), "", ""]
    .join("\n");
  const at = report.indexOf("\n---\n");
  return at < 0 ? `${contents}${report}` : `${report.slice(0, at + 1)}${contents}${report.slice(at + 1)}`;
}

function writeExample(run) {
  const figures = [[run.rollout.plots[0].path, "rollout.png"], [run.esPlot.path, "event-study.png"],
    [run.honestPlot.path, "honestdid.png"]];
  for (const [from, to] of figures) copyFileSync(from, join(HERE, to));
  // The session report names temporary plot paths; point them at the copies.
  let report = readFileSync(run.report.path, "utf8");
  for (const [from, to] of figures) report = report.split(from).join(to);
  writeFileSync(join(HERE, "report.md"), withContents(report));
  const r = results(run);
  writeFileSync(join(HERE, "results.json"), `${JSON.stringify(r, null, 2)}\n`);
  writeFileSync(join(HERE, "README.md"), readme(r));
}

const client = await startMcpClient({ serverPath: SERVER, name: "mpdta-example",
  requestTimeoutMs: REQUEST_TIMEOUT_MS });
try {
  writeExample(await runAnalysis(client));
  console.log(`Wrote the mpdta example to ${HERE}`);
} finally {
  await client.close();
}
