#!/usr/bin/env node
// A stand-in did-mcp server for offline tests of the shared client and the
// MCP audits. It lists every tool with the argument names declared in
// mcp/src/tools/*.ts, rejects unknown or missing arguments like the real
// server, and answers with small payloads shaped like the real tools'.
//
// FAKE_MCP_MODE (comma-separated):
//   crash-at-start      exit 4 before answering anything
//   crash-on=<tool>     exit 3 when <tool> is called
//   error-on=<tool>     return an isError result for <tool>
//   silent-on=<method>  never answer <method> (e.g. tools/list)
//   persist-on=<tool>   return <tool>'s payload through a file on disk
//   bad-ci=<dataset>    give <dataset> a CS CI that covers zero
//   drop-arg=<tool>.<argument>  leave <argument> out of <tool>'s schema
// FAKE_MCP_CALL_LOG: append every tools/call as one JSON line.
// FAKE_MCP_OUT_DIR: where plots and reports are written.
//
// ## Contents
// - [Payloads](#payloads)
// - [Protocol](#protocol)

import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { argumentProblems } from "../../mcp/scripts/lib/mcp-client.mjs";
import { listedInputSchema, readToolSchemas } from "./mcp-tool-schemas.mjs";

const MODE = (process.env.FAKE_MCP_MODE ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const modeValues = (key) => MODE.filter((m) => m.startsWith(`${key}=`)).map((m) => m.slice(key.length + 1));
const OUT_DIR = process.env.FAKE_MCP_OUT_DIR || mkdtempSync(join(tmpdir(), "fake-mcp-"));
const dropArgs = (schemas) => new Map([...schemas].map(([name, schema]) => {
  const dropped = modeValues("drop-arg").filter((d) => d.startsWith(`${name}.`)).map((d) => d.slice(name.length + 1));
  return [name, { ...schema, declared: schema.declared.filter((a) => !dropped.includes(a)),
    required: schema.required.filter((a) => !dropped.includes(a)) }];
}));
const SCHEMAS = dropArgs(readToolSchemas());
const GRID_TOP_BREAKDOWN = 0.75;

if (MODE.includes("crash-at-start")) {
  process.stderr.write("fake server: crash-at-start\n");
  process.exit(4);
}

// Per-dataset numbers chosen to satisfy the shared benchmark table.
const DATASET_RESULTS = {
  "medicaid-insurance": { att: 0.07, ci: [0.03, 0.11], severity: "MINIMAL" },
  "medicaid-mortality": { att: 1.2, ci: [-0.4, 2.8], severity: "MILD" },
  "teacher-bargaining": { att: 0.01, ci: [-0.05, 0.07], severity: "MODERATE" },
  "divorce-laws": { att: -0.04, ci: [-0.3, 0.2], severity: "MODERATE" },
  "sentencing-laws": { att: -0.15, ci: [-0.3, 0.0], severity: "MILD" },
  "bank-deregulation": { att: 0.01, ci: [-0.02, 0.04], severity: "SEVERE" },
};

let dataset = "medicaid-insurance";
const counters = new Map();
const nextHandle = (type) => {
  const n = (counters.get(type) ?? 0) + 1;
  counters.set(type, n);
  return `${type}_${n}`;
};

// ## Payloads

function writeFile(name, content) {
  mkdirSync(OUT_DIR, { recursive: true });
  const path = join(OUT_DIR, name);
  writeFileSync(path, content);
  return path;
}

function estimatePayload(args) {
  const base = DATASET_RESULTS[dataset];
  const ci = args.estimator === "cs" && modeValues("bad-ci").includes(dataset) ? [-0.5, 0.9] : base.ci;
  const att = args.estimator === "cs" ? base.att : base.att + 0.001;
  return {
    handle: nextHandle("estimate"),
    estimator: args.estimator,
    overall: { att, se: 0.01, ci_lower: ci[0], ci_upper: ci[1] },
    metadata: { warnings: args.estimator === "staggered" ? ["small groups"] : [] },
  };
}

function honestPayload(args) {
  const grid = args.Mbarvec ?? [0, 0.5, 1, 1.5, 2];
  const nPost = 6;
  return {
    handle: nextHandle("honest"),
    robust: grid.map((Mbar) => ({ Mbar, lb: 0.02 - Mbar / 10, ub: 0.12 + Mbar / 10 })),
    breakdown_M: GRID_TOP_BREAKDOWN,
    breakdown_censored: false,
    significant_original: true,
    target: args.target ?? "post_average",
    target_label: "average of post-period effects e=0..5",
    l_vec: Array(nPost).fill(1 / nPost),
  };
}

const PAYLOADS = {
  did_ping: (args) => ({ pong: true, echo: args.echo ?? null }),
  did_session: (args) => (args.action === "status"
    ? { handleCount: counters.size, pool: { activeWorkerId: "worker_1" } }
    : { handleCount: counters.size, handles: [] }),
  did_load_panel: (args) => {
    dataset = basename(args.path, ".csv");
    return { handle: nextHandle("panel"), n_obs: 100, n_units: 10 };
  },
  did_check_panel: () => ({ overall_ok: true }),
  did_profile_design: () => ({ timing: "STAGGERED", route: "STAGGERED", never_treated: 1, ever_treated: 9 }),
  did_recode_never_treated: () => ({ handle: nextHandle("panel") }),
  did_plot_rollout: () => {
    const handle = nextHandle("plot");
    return { plots: [{ handle, path: writeFile(`${handle}.png`, "png") }] };
  },
  did_diagnose_twfe: () => ({ overall_severity: DATASET_RESULTS[dataset].severity, warnings: [] }),
  did_estimate: estimatePayload,
  did_compare_estimators: (args) => ({
    envelopes: Object.fromEntries(args.estimators.map((e) => [e, { overall: { att: 0.05 } }])),
    table: args.estimators.map((e) => ({ estimator: e, att: 0.05 })),
  }),
  did_robustness: (args) => {
    const att = DATASET_RESULTS[dataset].att;
    const rows = [
      { row: 1, dimension: "base", change: "base specification", estimator: "cs", status: "ok", att, se: 0.01,
        same_target: true },
      { row: 2, dimension: "control_group", change: "control_group = nevertreated (base: notyettreated)",
        estimator: "cs", status: "ok", att: att + 0.002, se: 0.01, same_target: true },
      { row: 3, dimension: "cluster", change: "cluster_var", estimator: "cs", status: "skipped",
        message: "No column above the unit keeps treatment timing constant." },
    ];
    const block = { n: 2, rows: [1, 2], att_min: att, att_max: att + 0.002, n_opposite_sign: 0,
      rows_changing_significance: [] };
    return { panel: args.panel_id, base_estimator: args.estimator ?? "cs", dimensions: args.vary ?? [], rows,
      summary: { base_att: att, n_rows: rows.length, n_ok: 2, n_error: 0, n_skipped: 1,
        same_target: { ...block, max_abs_diff_from_base: 0.002 },
        other_target: { n: 0, rows: [], n_opposite_sign: null, rows_changing_significance: [] },
        n_target_unknown: 0 },
      notes: ["Fix the base specification before reading this grid."], seed_used: 20260101 };
  },
  did_extract_event_study: () => ({ handle: nextHandle("event_study"), n: 11, tVec: [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5] }),
  did_power_analysis: (args) => ({
    handle: nextHandle("power"),
    detectable_slopes: (args.target_powers ?? [0.8]).map((p) => ({ target_power: p, slope: p / 100 })),
  }),
  did_honest_sensitivity: honestPayload,
  did_plot: () => {
    const handle = nextHandle("plot");
    return { handle, path: writeFile(`${handle}.png`, "png") };
  },
  did_drdid: () => ({ handle: nextHandle("estimate"), overall: { att: 0.02, se: 0.01 } }),
  did_report: () => ({ path: writeFile("report.md", "# report\n"), preview: "# report" }),
  did_export_replay: () => {
    const dir = join(OUT_DIR, "replay");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "analysis.R"), "# replay\n");
    return { dir, steps: 1, files: ["analysis.R"] };
  },
};

// ## Protocol

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const textResult = (data, isError = false) => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
  ...(isError ? { isError: true } : {}),
});

function persisted(data) {
  const filepath = writeFile(`result_${Date.now()}.json`, JSON.stringify(data));
  return textResult({ _persisted: true, filepath, message: "Result too large", preview_text: "{" });
}

function callTool({ name, arguments: args = {} }) {
  if (process.env.FAKE_MCP_CALL_LOG) appendFileSync(process.env.FAKE_MCP_CALL_LOG, `${JSON.stringify({ name, args })}\n`);
  if (modeValues("crash-on").includes(name)) {
    process.stderr.write(`fake server: crash-on ${name}\n`);
    process.exit(3);
  }
  const schema = SCHEMAS.get(name);
  if (!schema) return textResult({ error: true, message: `Unknown tool: ${name}` }, true);
  const problems = argumentProblems(listedInputSchema(schema), args);
  if (problems.length > 0) {
    return textResult({ error: true, message: `Invalid arguments for ${name}: ${problems.join("; ")}` }, true);
  }
  if (modeValues("error-on").includes(name)) return textResult({ error: true, message: `${name} failed: forced` }, true);
  const data = PAYLOADS[name](args);
  return modeValues("persist-on").includes(name) ? persisted(data) : textResult(data);
}

function handle(message) {
  if (message.id === undefined || modeValues("silent-on").includes(message.method)) return;
  const results = {
    initialize: () => ({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake" } }),
    "tools/list": () => ({
      tools: [...SCHEMAS.values()].map((s) => ({ name: s.name, inputSchema: listedInputSchema(s) })),
    }),
    "tools/call": () => callTool(message.params ?? {}),
  };
  const result = results[message.method];
  if (!result) {
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `no method ${message.method}` } });
    return;
  }
  send({ jsonrpc: "2.0", id: message.id, result: result() });
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let idx = buffer.indexOf("\n");
  while (idx !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (line) handle(JSON.parse(line));
    idx = buffer.indexOf("\n");
  }
});
process.stdin.on("end", () => process.exit(0));
