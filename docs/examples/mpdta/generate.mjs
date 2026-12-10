#!/usr/bin/env node
// ## Contents
// - [Setup](#setup)
// - [Data](#data)
// - [Run the five steps](#run-the-five-steps)
// - [Replay](#replay)
// - [Results](#results)
// - [README](#readme)
// - [Write the example](#write-the-example)
//
// Regenerates docs/examples/mpdta/: runs the README quick-start analysis of
// did::mpdta through the did-mcp server, exports the replay folder, reruns it
// with R alone, and saves the report, the figures and the key numbers. Every
// number in the generated README.md comes from a tool result. Usage, from the
// repo root after `cd mcp && npm ci && npm run build`:
//   node docs/examples/mpdta/generate.mjs
// DID_MCP_SERVER points at another server build (default: mcp/dist/index.js).

// ## Setup
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startMcpClient } from "../../../mcp/scripts/lib/mcp-client.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..", "..");
const SERVER = process.env.DID_MCP_SERVER || join(ROOT, "mcp", "dist", "index.js");
const FIXTURE = join(ROOT, "mcp", "test", "fixtures", "mpdta.csv");
const REPLAY_DIR = join(HERE, "replay");
const SEED = 20231;
const CLUSTER_VAR = "state";
const ESTIMATORS = ["cs", "sa", "bjs", "did2s", "staggered"];
const ESTIMATOR_NAMES = {
  cs: "Callaway–Sant'Anna", sa: "Sun–Abraham", bjs: "Imputation (Borusyak–Jaravel–Spiess)",
  did2s: "Two-stage DiD (Gardner)", staggered: "Roth–Sant'Anna (staggered)",
};
const COMPARISON_NAMES = { nevertreated: "never treated", notyettreated: "not yet treated",
  last_treated_cohort: "last-treated cohort" };
const VERSION_PACKAGES = ["did", "fixest", "didimputation", "did2s", "staggered",
  "bacondecomp", "TwoWayFEWeights", "pretrends", "HonestDiD"];
const REQUEST_TIMEOUT_MS = 900_000;
const REPLAY_TIMEOUT_MS = 1_800_000;

// Four significant digits, as did_report prints numbers.
const sig = (x) => (Number.isFinite(x) ? String(Number(x.toPrecision(4))) : "NA");
const pct = (x) => (Number.isFinite(x) ? `${x.toFixed(1)}%` : "NA");
const share = (x) => (Number.isFinite(x) ? `${Math.round(100 * x)}%` : "NA");
const ci = (lb, ub) => `[${sig(lb)}, ${sig(ub)}]`;
// Rounded down: the robust interval excludes zero at every M̄ up to the breakdown value.
const floor3 = (x) => (Number.isFinite(x) ? String(Math.floor(x * 1000) / 1000) : "NA");
// "2004, 2006 or 2007"
const orList = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}`);
// jsonlite writes a length-1 vector as a scalar.
const asArray = (x) => (x === undefined || x === null ? [] : [].concat(x));

// ## Data
// mpdta's county code is the state FIPS code times 1000 plus the county code.
// Treatment, a state minimum-wage increase, is set by state, so standard errors
// cluster by state; did::mpdta has no state column, so it is added here.
function writePanel(dir) {
  const [header, ...rows] = readFileSync(FIXTURE, "utf8").trim().split("\n");
  const county = header.split(",").map((c) => c.replaceAll('"', "")).indexOf("countyreal");
  const withState = rows.map((row) => `${row},${Math.floor(Number(row.split(",")[county]) / 1000)}`);
  const path = join(dir, "mpdta.csv");
  writeFileSync(path, `${[`${header},"${CLUSTER_VAR}"`, ...withState].join("\n")}\n`);
  return path;
}

// ## Run the five steps
async function runAnalysis(client, dataPath) {
  const call = (name, args) => client.callTool(name, args);
  const ping = await call("did_ping", {});
  const panel = await call("did_load_panel", { path: dataPath, id_var: "countyreal", time_var: "year",
    treat_timing_var: "first.treat", outcome_var: "lemp" });
  const check = await call("did_check_panel", { panel_id: panel.handle });
  const profile = await call("did_profile_design", { panel_id: panel.handle });
  const rollout = await call("did_plot_rollout", { panel_id: panel.handle, plot_type: "rollout" });
  const twfe = await call("did_diagnose_twfe", { panel_id: panel.handle });
  const compare = await call("did_compare_estimators", { panel_id: panel.handle,
    estimators: ESTIMATORS, seed: SEED, cluster_var: CLUSTER_VAR });
  const eventStudy = await call("did_extract_event_study", { estimate_id: compare.envelopes.cs.handle });
  const power = await call("did_power_analysis", { event_study_id: eventStudy.handle,
    target_powers: [0.5, 0.8] });
  const honest = await call("did_honest_sensitivity", { event_study_id: eventStudy.handle,
    method: "relative_magnitudes" });
  const esPlot = await call("did_plot", { source_id: eventStudy.handle,
    title: "Callaway–Sant'Anna event study, mpdta" });
  const honestPlot = await call("did_plot", { source_id: honest.handle,
    title: "HonestDiD relative magnitudes: overall ATT" });
  const report = await call("did_report", {});
  const replay = await call("did_export_replay", { dir: REPLAY_DIR, include_data: true, overwrite: true });
  return { ping, check, profile, rollout, twfe, compare, eventStudy, power, honest, esPlot, honestPlot,
    report, replay };
}

// ## Replay
// Reruns the exported analysis.R with R alone; it prints REPLAY MATCH when every
// step reproduces the session's results and exits with status 1 otherwise.
function rerunReplay() {
  const run = spawnSync("Rscript", ["analysis.R"], { cwd: REPLAY_DIR, encoding: "utf8",
    timeout: REPLAY_TIMEOUT_MS });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const line = output.split("\n").map((l) => l.trim()).find((l) => l.startsWith("REPLAY "));
  if (run.status !== 0 || !line?.startsWith("REPLAY MATCH")) {
    throw new Error(`The replay did not reproduce the session:\n${output.slice(-4000)}`);
  }
  return line;
}

// ## Results
function versions(ping) {
  const pkgs = ping.bridge.package_provenance?.packages ?? [];
  const byName = Object.fromEntries(pkgs.map((p) => [p.name, p.version]));
  return { R: ping.bridge.r_version, ...Object.fromEntries(VERSION_PACKAGES.map((n) => [n, byName[n] ?? "not installed"])) };
}

function estimateRow(envelope) {
  if (!envelope) return null;
  const md = envelope.metadata;
  return { ...envelope.overall, comparisonGroup: md.control_group, clusters: md.clusters };
}

function results(run, replayCheck) {
  const { profile, twfe, compare, eventStudy, power, honest } = run;
  const cs = compare.envelopes.cs;
  return {
    seed: SEED,
    clusterVar: CLUSTER_VAR,
    versions: versions(run.ping),
    design: { route: profile.route, cohorts: profile.cohort_dates, units: profile.n_units,
      periods: profile.n_periods, everTreated: profile.ever_treated, neverTreated: profile.never_treated,
      balanced: profile.is_balanced, checksPassed: run.check.overall_ok,
      assignmentLevels: asArray(profile.assignment_levels), assignmentNote: profile.assignment_note },
    twfe: { severity: twfe.overall_severity, beta: twfe.weights?.beta, bacon: twfe.bacon,
      weights: twfe.weights, recommendation: twfe.recommendation },
    estimates: Object.fromEntries(ESTIMATORS.map((e) => [e, estimateRow(compare.envelopes[e])])),
    estimatorErrors: compare.errors,
    clusters: cs.metadata.clusters,
    reliabilityNotes: asArray(cs.metadata.reliability_notes),
    eventStudy: cs.event_study,
    eventComposition: asArray(cs.metadata.event_composition),
    eventStudyBasePeriod: cs.metadata.base_period,
    eventStudyBands: cs.metadata.ci_type,
    eventStudyCovariance: eventStudy.vcov_source,
    power: { referencePeriod: power.reference_period, target: power.target,
      detectableSlopes: power.detectable_slopes, seed: power.seed_used },
    sensitivity: { target: honest.target, targetLabel: honest.target_label,
      targetEstimate: honest.target_estimate, targetSe: honest.target_se, lVec: asArray(honest.l_vec),
      original: honest.original,
      robust: honest.robust, breakdownM: honest.breakdown_M, breakdownCensored: honest.breakdown_censored,
      significantOriginal: honest.significant_original, notes: asArray(honest.notes) },
    replay: { steps: run.replay.steps, check: replayCheck },
  };
}

// ## README
function estimatesSection(r) {
  const rows = ESTIMATORS.filter((e) => r.estimates[e]).map((e) => {
    const o = r.estimates[e];
    const mark = o.clusters?.applied === false ? " ¹" : "";
    return `| ${ESTIMATOR_NAMES[e]}${mark} | ${COMPARISON_NAMES[o.comparisonGroup] ?? o.comparisonGroup ?? "—"} | ${sig(o.att)} | ${sig(o.se)} | ${ci(o.ci_lower, o.ci_upper)} |`;
  });
  const unclustered = ESTIMATORS.some((e) => r.estimates[e]?.clusters?.applied === false);
  return `Overall ATT from each estimator (seed ${r.seed}). Each is the average effect over treated
county-years; the estimators differ in their comparison groups and in how they estimate the
untreated outcomes. Their agreement shows that the answer does not hinge on those choices. It
is not five independent confirmations: all five use the same data and rely on parallel trends.

| Estimator | Comparison group | ATT | SE | 95% CI |
|---|---|---:|---:|---|
${rows.join("\n")}
${unclustered ? "\n¹ `staggered` cannot cluster: its standard error treats counties as independent.\n" : ""}`;
}

function eventStudySection(r) {
  const comp = Object.fromEntries(r.eventComposition.map((c) => [String(c.event_time), c]));
  const rows = r.eventStudy.map((row) => {
    const c = comp[String(row.event_time)];
    const who = c ? `${asArray(c.cohorts).join(", ")} | ${c.n_treated_units} | ${c.n_treated_clusters}` : " | | ";
    return row.is_reference
      ? `| ${row.event_time} | 0 (reference) | | | ${who} |`
      : `| ${row.event_time} | ${sig(row.estimate)} | ${sig(row.se)} | ${ci(row.ci_lower, row.ci_upper)} | ${who} |`;
  });
  const bootstrapped = r.eventStudyBands === "uniform";
  const covariance = {
    influence_function: "influence-function covariance",
    influence_function_clustered: `influence-function covariance, clustered by ${r.clusters?.var},`,
  }[r.eventStudyCovariance] ?? `${r.eventStudyCovariance} covariance`;
  return `Callaway–Sant'Anna event study (${r.eventStudyBasePeriod} base period; ${bootstrapped
    ? `multiplier-bootstrap standard errors, seed ${r.seed}` : "analytic standard errors"}; ${r.eventStudyBands} 95% bands).
The last three columns say which cohorts inform each event time, and how many treated counties
and states.

| Event time | Estimate | SE | 95% band | Cohorts | Treated counties | Treated states |
|---:|---:|---:|---|---|---:|---:|
${rows.join("\n")}

![Event study](event-study.png)

The figure shows pointwise 95% intervals, estimate ± 1.96 SE, with standard errors from the
${covariance} that Steps 4 and 5 use. The table's ${bootstrapped
    ? "standard errors come from the bootstrap and its bands are uniform over event times"
    : `bands are ${r.eventStudyBands}`}, so the two sets of intervals differ.`;
}

function powerSection(r) {
  const p = r.power;
  const at = (power) => p.detectableSlopes.find((x) => x.target_power === power) ?? {};
  const s50 = at(0.5), s80 = at(0.8);
  return `With the reference period at ${p.referencePeriod}, the pre-test would detect a linear
pre-trend of slope ${sig(s50.slope)} per year, in log employment, with 50% power, and
${sig(s80.slope)} with 80% power. Continued after treatment, the 50%-power trend, which the
pre-test misses half the time, would bias the overall ATT (estimate ${sig(p.target?.estimate)}) by
${sig(s50.implied_bias)}, ${share(s50.bias_ratio)} of the estimate; the 80%-power trend would bias it by
${sig(s80.implied_bias)}, ${share(s80.bias_ratio)}. A pre-test that finds no pre-trend is therefore weak
evidence of parallel trends here.`;
}

function sensitivitySection(r) {
  const s = r.sensitivity;
  const robustRows = s.robust.map((row) => `| ${row.Mbar} | ${ci(row.lb, row.ub)} |`);
  const breakdown = s.significantOriginal === false ? "0"
    : `${s.breakdownCensored ? "at least " : ""}${floor3(s.breakdownM)}`;
  const weights = r.eventComposition.filter((c) => c.event_time >= 0);
  const notes = s.notes.map((n) => `- ${n}`).join("\n");
  return `Target: the overall ATT. HonestDiD weights the post-period effects at
e = ${weights.map((c) => c.event_time).join(", ")} by the treated counties observed at each
(${weights.map((c) => c.n_treated_units).join(", ")}), so the target is the same average as the
overall ATT: estimate ${sig(s.targetEstimate)}, against ${sig(r.estimates.cs?.att)} from \`did\`'s
simple aggregation. An equal-weight average of the four event times would instead give the
2004 cohort, alone at e = 2 and 3, half the weight.

Original 95% CI: ${ci(s.original.lb, s.original.ub)}, from a standard error of ${sig(s.targetSe)} that holds
the event-time weights fixed. \`did\`'s own interval for the overall ATT, ${ci(r.estimates.cs?.ci_lower, r.estimates.cs?.ci_upper)}
(SE ${sig(r.estimates.cs?.se)}), is wider because it also reflects the uncertainty in the cohort
shares, which ${r.clusters?.n_treated_clusters} treated states pin down only loosely.

| M̄ | Robust 95% CI |
|---:|---|
${robustRows.join("\n")}

Breakdown M̄ = **${breakdown}** (rounded down): the largest M̄ whose robust interval excludes zero.
The interval for the overall ATT excludes zero as long as each post-treatment change in the
violation of parallel trends, from one period to the next, is at most ${breakdown} times the
largest such change before treatment.
${notes ? `\n${notes}\n` : ""}
![HonestDiD sensitivity](honestdid.png)`;
}

function readme(r) {
  const d = r.design, w = r.twfe.weights, b = r.twfe.bacon, cl = r.clusters;
  const versionLine = Object.entries(r.versions).map(([k, v]) => `${k} ${v}`).join(", ");
  const cautions = r.reliabilityNotes.map((n) => `- ${n}`).join("\n");
  return `# Example: the quick-start analysis of \`mpdta\`

This folder holds the output of the [README quick start](../../../README.md#quick-start): the
five-step analysis of \`did::mpdta\` run through the \`did-mcp\` tools. It is regenerated by
[\`generate.mjs\`](generate.mjs); every number below comes from a tool result, and
[\`replay/\`](replay/) reruns the analysis with R alone.

**Data.** ${d.units} US counties observed over ${d.periods} years; the outcome is log teen
employment (\`lemp\`). Treatment is a state minimum-wage increase: ${d.everTreated} counties are first
treated in ${orList(d.cohorts)}, and ${d.neverTreated} are never treated. The panel is
${d.balanced ? "balanced" : "unbalanced"}, and the panel checks ${d.checksPassed ? "found no problems" : "flagged problems"}.

**Clustering.** The county code's leading digits are the state FIPS code, which
\`generate.mjs\` adds as a \`${r.clusterVar}\` column. \`did_profile_design\` reports: "${d.assignmentNote}"
Standard errors therefore cluster by ${cl.var}: ${cl.n_clusters} states, ${cl.n_treated_clusters} of them treated.

## 1. Design

Route: **${d.route}**, with ${d.cohorts.length} treatment cohorts and ${d.neverTreated > 0
    ? "a never-treated comparison group" : "no never-treated units"}.

![Treatment rollout](rollout.png)

## 2. TWFE diagnostics

These describe the comparisons a two-way fixed-effects regression makes; they do not measure
its bias.

- Goodman-Bacon decomposition: forbidden comparisons (later- vs earlier-treated units) carry
  ${pct(b.forbidden_weight_pct)} of the TWFE weight (severity label ${b.severity}).
- TwoWayFEWeights: ${w.n_negative} of ${w.n_positive + w.n_negative} treated cells get negative weights
  (${pct(w.negative_cell_share_pct)}); the negative weights sum to ${sig(-Math.abs(w.negative_weight_sum))}; σ_fe/|β| = ${sig(w.sensitivity_ratio)} (${w.severity}).
- Overall severity label: **${r.twfe.severity}**. TWFE coefficient β = ${sig(r.twfe.beta)}.

## 3. Robust estimates

${estimatesSection(r)}
${eventStudySection(r)}
${cautions ? `\n**Cautions.**\n\n${cautions}\n` : ""}
## 4. Pre-trend power

${powerSection(r)}

## 5. HonestDiD sensitivity

${sensitivitySection(r)}

## Replay

\`did_export_replay\` wrote [\`replay/\`](replay/): \`analysis.R\` with one block per tool call
(${r.replay.steps} steps), the \`did-mcp\` R sources, the data, the package versions and the
expected results. A coauthor reruns it without an agent, Node or the MCP server:

\`\`\`bash
cd docs/examples/mpdta/replay && Rscript analysis.R
\`\`\`

The last rerun printed: \`${r.replay.check}\`

## Files

- [\`report.md\`](report.md) — the \`did_report\` narrative for the session.
- [\`results.json\`](results.json) — the numbers above.
- [\`replay/\`](replay/) — the agent-free replay.
- \`rollout.png\`, \`event-study.png\`, \`honestdid.png\` — the figures.

Generated ${new Date().toLocaleDateString("en-CA")} with ${versionLine}.
`;
}

// ## Write the example
// GitHub heading anchor: lower case, punctuation dropped, each space a hyphen.
const anchor = (heading) => heading.toLowerCase().trim()
  .replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

// Long Markdown files in this repository open with a Contents list (AGENTS.md).
// It goes after the first "---" rule if there is one, else after the intro.
function withContents(markdown) {
  const headings = markdown.split("\n").filter((line) => line.startsWith("## "))
    .map((line) => line.slice(3));
  const contents = ["## Contents", "", ...headings.map((h) => `- [${h}](#${anchor(h)})`), "", ""]
    .join("\n");
  const rule = markdown.indexOf("\n---\n");
  const at = rule >= 0 ? rule + 5 : markdown.indexOf("\n## ") + 1;
  return `${markdown.slice(0, at)}${contents}${markdown.slice(at)}`;
}

// Copies the figures and the report while the server's session files exist.
function copySessionFiles(run) {
  const figures = [[run.rollout.plots[0].path, "rollout.png"], [run.esPlot.path, "event-study.png"],
    [run.honestPlot.path, "honestdid.png"]];
  for (const [from, to] of figures) copyFileSync(from, join(HERE, to));
  // The session report names temporary plot paths; point them at the copies.
  let report = readFileSync(run.report.path, "utf8");
  for (const [from, to] of figures) report = report.split(from).join(to);
  writeFileSync(join(HERE, "report.md"), withContents(report));
}

function writeResults(run, replayCheck) {
  const r = results(run, replayCheck);
  writeFileSync(join(HERE, "results.json"), `${JSON.stringify(r, null, 2)}\n`);
  writeFileSync(join(HERE, "README.md"), withContents(readme(r)));
}

const scratch = mkdtempSync(join(tmpdir(), "mpdta-example-"));
const client = await startMcpClient({ serverPath: SERVER, name: "mpdta-example",
  requestTimeoutMs: REQUEST_TIMEOUT_MS });
let run;
try {
  run = await runAnalysis(client, writePanel(scratch));
  copySessionFiles(run);
} finally {
  await client.close();
  rmSync(scratch, { recursive: true, force: true });
}
writeResults(run, rerunReplay());
console.log(`Wrote the mpdta example to ${HERE}`);
