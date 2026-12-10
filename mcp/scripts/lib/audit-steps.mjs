// The did_* tool checks (one per server tool) the MCP audits run on each DID Examples dataset.
// Arguments come from pure builders (also used by the argument preflight and
// the offline argument test); expectations come from the shared benchmark
// table in scripts/did-examples-lib.mjs and scorers in scripts/audit-results.mjs.
//
// ## Contents
// - [Arguments](#arguments)
// - [Cells](#cells)
// - [Steps](#steps)
// - [Dataset runner](#dataset-runner)

import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AUDIT_SETTINGS,
  exampleBenchmark,
  fmt,
  weightsFor,
} from "../../../scripts/did-examples-lib.mjs";
import {
  AUDIT_ESTIMATORS,
  scoreCsBenchmark,
  scoreDesign,
  scoreEstimators,
  scoreHonest,
  scorePower,
  scoreTwfeSeverity,
} from "../../../scripts/audit-results.mjs";
import { argumentProblems } from "./mcp-client.mjs";

export const AUDIT_TOOLS = Object.freeze([
  "did_ping", "did_session", "did_load_panel", "did_check_panel", "did_profile_design",
  "did_recode_never_treated", "did_plot_rollout", "did_diagnose_twfe", "did_estimate",
  "did_compare_estimators", "did_robustness", "did_extract_event_study", "did_power_analysis",
  "did_honest_sensitivity", "did_plot", "did_drdid", "did_report", "did_export_replay",
]);
const ROLLOUT_SIZE_INCHES = Object.freeze({ width: 9, height: 7 });
// Dimensions the audit varies around the audited cs estimate: cs-only changes
// and the clustering level, which are cheap and touch the grid's own code.
const ROBUSTNESS_VARY = Object.freeze(["control_group", "anticipation", "cluster"]);
const RELATIVE_TOLERANCE = 1e-8;
const S = AUDIT_SETTINGS;

// ## Arguments

export function estimateArgs(prepared, estimator, panelId) {
  const weights = weightsFor(prepared.name, estimator);
  const cs = estimator !== "cs" ? {} : {
    control_group: exampleBenchmark(prepared.name).csControlGroup,
    base_period: S.csBasePeriod,
    bstrap: false,
    cband: false,
  };
  return {
    panel_id: panelId,
    estimator,
    outcome_var: prepared.loadArgs.outcome_var,
    ...S.estimateWindow,
    ...(weights ? { weights_var: weights } : {}),
    ...cs,
  };
}

// One builder per tool: (prepared, state) -> arguments.
export const TOOL_ARGS = Object.freeze({
  did_ping: (p) => ({ echo: p.name }),
  did_session: () => ({ action: "status" }),
  did_load_panel: (p) => ({ ...p.loadArgs }),
  did_check_panel: (_p, s) => ({ panel_id: s.panelId }),
  did_profile_design: (_p, s) => ({ panel_id: s.panelId }),
  did_recode_never_treated: (_p, s) => ({ panel_id: s.panelId, target: "zero" }),
  did_plot_rollout: (p, s) => ({ panel_id: s.panelId, plot_type: "rollout",
    outcome_var: p.loadArgs.outcome_var, title: p.title, ...ROLLOUT_SIZE_INCHES }),
  did_diagnose_twfe: (p, s) => ({ panel_id: s.panelId, outcome_var: p.loadArgs.outcome_var }),
  did_compare_estimators: (p, s) => ({ panel_id: s.panelId, estimators: [...S.compareEstimators],
    outcome_var: p.loadArgs.outcome_var, ...S.eventStudyWindow, stop_on_error: false }),
  did_robustness: (p, s) => ({ ...estimateArgs(p, "cs", s.panelId), vary: [...ROBUSTNESS_VARY] }),
  did_extract_event_study: (_p, s) => ({ estimate_id: s.eventStudySource, ...S.eventStudyWindow }),
  did_power_analysis: (_p, s) => ({ event_study_id: s.eventStudyId, target_powers: [...S.powerTargets] }),
  did_honest_sensitivity: (_p, s) => ({ event_study_id: s.eventStudyId, Mbarvec: [...S.honestMbarGrid],
    target: S.honestTarget, max_pre_periods: S.honestMaxPrePeriods, max_post_periods: S.honestMaxPostPeriods }),
  did_plot: (_p, s) => ({ source_id: s.eventStudyId }),
  did_drdid: (p, s) => ({ panel_id: s.panelId, ...p.drdid, boot: false }),
  did_report: () => ({}),
  did_export_replay: () => ({}),
});

const PLACEHOLDER_STATE = Object.freeze({ panelId: "panel_1", eventStudySource: "estimate_1",
  eventStudyId: "event_study_1" });

// Every call the audit makes for one dataset, with placeholder handles.
export function plannedToolCalls(prepared) {
  return AUDIT_TOOLS.flatMap((tool) => (tool === "did_estimate"
    ? AUDIT_ESTIMATORS.map((e) => ({ tool, args: estimateArgs(prepared, e, PLACEHOLDER_STATE.panelId) }))
    : [{ tool, args: TOOL_ARGS[tool](prepared, PLACEHOLDER_STATE) }]))
    .concat([{ tool: "did_session", args: { action: "list" } }]);
}

// Problems with the planned calls under the schemas a server lists.
export function preflightProblems(prepared, schemas) {
  return plannedToolCalls(prepared).flatMap(({ tool, args }) => {
    if (!schemas.has(tool)) return [`${tool}: not listed by the server`];
    return argumentProblems(schemas.get(tool), args).map((problem) => `${tool}: ${problem}`);
  });
}

// ## Cells

const result = (ok, detail, extra = {}) => ({ status: ok ? "PASS" : "FAIL", detail, ...extra });
const fromScore = (score, extra = {}) => ({ status: score.status, detail: score.detail, ...extra });
const fileHasBytes = (path) => Boolean(path && existsSync(path) && statSync(path).size > 0);

function warningsOf(payloads) {
  return payloads.flatMap((payload) => [
    ...(Array.isArray(payload?.warnings) ? payload.warnings.map((m) => ({ src: "tool", message: m })) : []),
    ...(Array.isArray(payload?.metadata?.warnings)
      ? payload.metadata.warnings.map((m) => ({ src: "metadata", message: m })) : []),
  ]).filter((w) => w.message !== null && w.message !== undefined && String(w.message).trim() !== "")
    .map((w) => ({ src: w.src, message: String(w.message) }));
}

function makeCell(tool, { status = "FAIL", detail = "", elapsed_ms = 0, errors = [], payloads = [],
  benchmark = null }) {
  return { tool, status, elapsed_ms, detail, errors, warnings: warningsOf(payloads), benchmark };
}

// ## Steps

async function call(ctx, tool, args = TOOL_ARGS[tool](ctx.prepared, ctx.state)) {
  return ctx.client.callTool(tool, args);
}

async function runEstimators(ctx) {
  const attempts = [];
  for (const estimator of AUDIT_ESTIMATORS) {
    try {
      const payload = await call(ctx, "did_estimate", estimateArgs(ctx.prepared, estimator, ctx.state.panelId));
      attempts.push({ estimator, ok: true, att: payload?.overall?.att, handle: payload?.handle, payload });
    } catch (error) {
      attempts.push({ estimator, ok: false, att: null, error: error.message });
    }
  }
  return attempts;
}

function scoreEstimateStep(ctx, attempts) {
  const bench = ctx.bench;
  const coverage = scoreEstimators(ctx.prepared.name, attempts);
  const cs = attempts.find((a) => a.estimator === "cs" && a.ok)?.payload;
  const csScore = scoreCsBenchmark({ att: cs?.overall?.att, range: bench.csAttRange,
    ci: [cs?.overall?.ci_lower, cs?.overall?.ci_upper], coversZero: bench.csCiCoversZero });
  const summary = attempts.map((a) => `${a.estimator}=${fmt(a.att)} (${coverage.estimators[a.estimator].status})`);
  const ok = coverage.status === "PASS" && csScore.status === "PASS";
  const handles = Object.fromEntries(attempts.filter((a) => a.ok && a.handle).map((a) => [a.estimator, a.handle]));
  return result(ok, `${coverage.passed}/${coverage.total} estimators ok — ${summary.join("; ")}` +
    (csScore.status === "PASS" ? "" : ` — ${csScore.detail}`), {
    errors: attempts.filter((a) => !a.ok).map((a) => `${a.estimator}: ${a.error}`),
    payloads: attempts.filter((a) => a.ok).map((a) => a.payload),
    benchmark: { attempts: attempts.map(({ estimator, ok: done, att }) => ({ estimator, ok: done, att })),
      coverage, cs: { ...csScore, ci: [cs?.overall?.ci_lower, cs?.overall?.ci_upper] } },
    state: { estimateHandles: handles, csAtt: cs?.overall?.att ?? null,
      eventStudySource: S.eventStudyEstimatorPreference.map((e) => handles[e]).find(Boolean) ?? null },
  });
}

// The grid's base row is did_estimate with the same arguments, so it must
// equal the audited cs estimate and keep its own target; rows that did not
// run must say why.
function scoreRobustness(ctx, r) {
  const rows = Array.isArray(r?.rows) ? r.rows : [];
  const base = rows[0];
  const csAtt = ctx.state.csAtt;
  const matchesCs = !Number.isFinite(csAtt) ||
    Math.abs(base?.att - csAtt) <= RELATIVE_TOLERANCE * Math.max(1, Math.abs(csAtt));
  const unexplained = rows.filter((row) => row.status !== "ok" && !row.message);
  const ok = base?.status === "ok" && Number.isFinite(base?.att) && matchesCs && base?.same_target === true &&
    unexplained.length === 0 && r?.summary?.n_rows === rows.length;
  const counts = ["ok", "skipped", "error"].map((s) => `${s}=${rows.filter((row) => row.status === s).length}`);
  return result(ok, `base ATT=${fmt(base?.att)} (cs estimate ${fmt(csAtt)}), rows ${counts.join(", ")}` +
    (unexplained.length > 0 ? `, ${unexplained.length} row(s) without a reason` : ""), {
    payloads: [r], benchmark: { base_att: base?.att, cs_att: csAtt, summary: r?.summary ?? null } });
}

const STEPS = [
  { tool: "did_ping", run: async (ctx) => {
    const r = await call(ctx, "did_ping");
    return result(r?.pong === true, `pong=${r?.pong}`, { payloads: [r] });
  } },
  { tool: "did_session", run: async (ctx) => {
    const r = await call(ctx, "did_session");
    return result(Boolean(r?.pool?.activeWorkerId), `active worker=${r?.pool?.activeWorkerId}`, { payloads: [r] });
  } },
  { tool: "did_load_panel", run: async (ctx) => {
    const r = await call(ctx, "did_load_panel");
    return result(Boolean(r?.handle), `handle=${r?.handle}, n_obs=${r?.n_obs}, n_units=${r?.n_units}`,
      { payloads: [r], benchmark: { n_obs: r?.n_obs, n_units: r?.n_units }, state: { panelId: r?.handle } });
  } },
  { tool: "did_check_panel", needs: ["panelId"], run: async (ctx) => {
    const r = await call(ctx, "did_check_panel");
    return result(r?.overall_ok === true, `overall_ok=${r?.overall_ok}`, { payloads: [r] });
  } },
  { tool: "did_profile_design", needs: ["panelId"], run: async (ctx) => {
    const r = await call(ctx, "did_profile_design");
    const score = scoreDesign({ timing: r?.timing, route: r?.route, neverTreated: r?.never_treated }, ctx.bench);
    return fromScore(score, { payloads: [r], benchmark: { timing: r?.timing, route: r?.route,
      never_treated: r?.never_treated, ever_treated: r?.ever_treated } });
  } },
  { tool: "did_recode_never_treated", needs: ["panelId"], run: async (ctx) => {
    const r = await call(ctx, "did_recode_never_treated");
    return result(typeof r?.handle === "string" && r.handle.startsWith("panel_"), `new handle=${r?.handle}`,
      { payloads: [r] });
  } },
  { tool: "did_plot_rollout", needs: ["panelId"], run: async (ctx) => {
    const r = await call(ctx, "did_plot_rollout");
    const plots = Array.isArray(r?.plots) ? r.plots : [];
    return result(plots.length > 0 && plots.every((p) => fileHasBytes(p.path)),
      `${plots.length} plot(s): ${plots.map((p) => p.path).join(", ")}`, { payloads: [r] });
  } },
  { tool: "did_diagnose_twfe", needs: ["panelId"], run: async (ctx) => {
    const r = await call(ctx, "did_diagnose_twfe");
    return fromScore(scoreTwfeSeverity(r?.overall_severity, ctx.bench.twfeSeverity),
      { payloads: [r], benchmark: { severity: r?.overall_severity } });
  } },
  { tool: "did_estimate", needs: ["panelId"], run: async (ctx) => scoreEstimateStep(ctx, await runEstimators(ctx)) },
  { tool: "did_compare_estimators", needs: ["panelId"], run: async (ctx) => {
    const r = await call(ctx, "did_compare_estimators");
    const envelopes = Object.keys(r?.envelopes ?? {});
    const rows = Array.isArray(r?.table) ? r.table.length : 0;
    return result(S.compareEstimators.every((e) => envelopes.includes(e)) && rows > 0,
      `envelopes=${envelopes.join(",")}, rows=${rows}`, { payloads: [r] });
  } },
  { tool: "did_robustness", needs: ["panelId"], run: async (ctx) => scoreRobustness(ctx, await call(ctx, "did_robustness")) },
  { tool: "did_extract_event_study", needs: ["eventStudySource"], run: async (ctx) => {
    const r = await call(ctx, "did_extract_event_study");
    const n = r?.n ?? r?.tVec?.length ?? 0;
    return result(n >= 2, `n=${n} from ${ctx.state.eventStudySource}`,
      { payloads: [r], benchmark: { n, source: ctx.state.eventStudySource }, state: { eventStudyId: r?.handle } });
  } },
  { tool: "did_power_analysis", needs: ["eventStudyId"], run: async (ctx) => {
    const r = await call(ctx, "did_power_analysis");
    return fromScore(scorePower(r?.detectable_slopes), { payloads: [r] });
  } },
  { tool: "did_honest_sensitivity", needs: ["eventStudyId"], run: async (ctx) => {
    const r = await call(ctx, "did_honest_sensitivity");
    const score = scoreHonest(r, { breakdownInGrid: ctx.bench.honestBreakdownInGrid });
    return fromScore(score, { payloads: [r], benchmark: { breakdown_M: r?.breakdown_M,
      breakdown_censored: r?.breakdown_censored, significant_original: r?.significant_original,
      target: r?.target, mbar_grid: S.honestMbarGrid } });
  } },
  { tool: "did_plot", needs: ["eventStudyId"], run: async (ctx) => {
    const r = await call(ctx, "did_plot");
    return result(fileHasBytes(r?.path), `path=${r?.path}`, { payloads: [r] });
  } },
  { tool: "did_drdid", needs: ["panelId"], run: async (ctx) => {
    const r = await call(ctx, "did_drdid");
    const { att, se } = r?.overall ?? {};
    return result(Number.isFinite(att) && Number.isFinite(se) && se > 0, `ATT=${fmt(att)}, SE=${fmt(se)}`,
      { payloads: [r], benchmark: { att, se } });
  } },
  { tool: "did_report", run: async (ctx) => {
    const r = await call(ctx, "did_report");
    const preview = typeof r?.preview === "string" ? r.preview : "";
    return result(Boolean(r?.path && existsSync(r.path)) && preview.length > 0,
      `path=${r?.path}, preview_len=${preview.length}`, { payloads: [r] });
  } },
  { tool: "did_export_replay", run: async (ctx) => {
    const r = await call(ctx, "did_export_replay");
    const script = r?.dir ? join(r.dir, "analysis.R") : null;
    return result(Boolean(script && existsSync(script)) && Number.isInteger(r?.steps) && r.steps > 0,
      `dir=${r?.dir}, steps=${r?.steps}`, { payloads: [r] });
  } },
];

const NEED_SOURCES = Object.freeze({ panelId: "did_load_panel", eventStudySource: "did_estimate",
  eventStudyId: "did_extract_event_study" });

async function runStep(step, ctx) {
  const missing = (step.needs ?? []).filter((key) => !ctx.state[key]);
  if (missing.length > 0) {
    const detail = `not run: needs a handle from ${missing.map((k) => NEED_SOURCES[k]).join(", ")}`;
    return { cell: makeCell(step.tool, { detail }), state: {} };
  }
  const started = Date.now();
  try {
    const { state = {}, ...outcome } = await step.run(ctx);
    return { cell: makeCell(step.tool, { ...outcome, elapsed_ms: Date.now() - started }), state };
  } catch (error) {
    const elapsed_ms = Date.now() - started;
    return { cell: makeCell(step.tool, { detail: `${step.tool} error: ${error.message}`,
      errors: [error.message], elapsed_ms }), state: {} };
  }
}

// ## Dataset runner

function failedCells(detail) {
  return Object.fromEntries(AUDIT_TOOLS.map((tool) => [tool, makeCell(tool, { detail, errors: [detail] })]));
}

async function finalHandleCount(client) {
  try {
    return (await client.callTool("did_session", { action: "list" }))?.handleCount ?? null;
  } catch (error) {
    return `did_session list failed: ${error.message}`;
  }
}

async function runSteps(ctx) {
  let state = {};
  let cells = {};
  for (const step of STEPS) {
    const { cell, state: next } = await runStep(step, { ...ctx, state });
    cells = { ...cells, [step.tool]: cell };
    state = { ...state, ...next };
    ctx.log?.(`  [${cell.status.padEnd(4)}] ${step.tool}: ${cell.detail}`);
  }
  return cells;
}

// Runs every step for one prepared dataset. `startClient()` returns a started
// McpClient. Never throws: failures are recorded in the returned cells.
export async function auditDataset({ prepared, startClient, log = null }) {
  const base = { name: prepared.name, title: prepared.title, source: prepared.source,
    preparedCsv: prepared.path, expected: prepared.expected };
  let client = null;
  try {
    client = await startClient(prepared.name);
    await client.listTools();
    const problems = preflightProblems(prepared, client.toolSchemas);
    if (problems.length > 0) {
      const detail = `not run: argument preflight failed: ${problems.join("; ")}`;
      return { ...base, preflightProblems: problems, cells: failedCells(detail) };
    }
    const cells = await runSteps({ client, prepared, bench: exampleBenchmark(prepared.name), log });
    const handles = await finalHandleCount(client);
    const session = { ...cells.did_session, benchmark: { final_handles: handles } };
    return { ...base, cells: { ...cells, did_session: session }, serverExit: client.exited };
  } catch (error) {
    return { ...base, cells: failedCells(`MCP server unavailable: ${error.message}`),
      startupError: error.message };
  } finally {
    await client?.close();
  }
}
