// ============================================================================
// did-mcp — Specification log: every estimate a session produced
// ============================================================================
// Pure functions. Lists each specification the estimation tools ran, in call
// order, with its overall ATT, so a reader sees every estimate and not only
// the one a report presents. The recorder keeps only calls that R answered
// without an error, so a failed did_estimate call is not listed; estimators
// that a comparison or a robustness grid could not run are listed with their
// reason. did_export_replay writes the table as specifications.md.

import type { RecordedCall } from "../types.js";

export type SpecificationStatus = "ok" | "error" | "skipped";

export type SpecificationRow = {
  /** Position of the recorded call in the session. */
  readonly call: number;
  readonly tool: string;
  readonly estimator: string;
  readonly specification: string;
  readonly status: SpecificationStatus;
  readonly att: number | null;
  readonly se: number | null;
  readonly ci_lower: number | null;
  readonly ci_upper: number | null;
  readonly n_units: number | null;
  /** Error message or skip reason. */
  readonly note: string | null;
};

type JsonObject = Readonly<Record<string, unknown>>;
type Extractor = (call: RecordedCall) => readonly SpecificationRow[];

/**
 * Request settings that define a specification, in display order: the model,
 * then the inference settings that change a standard error (bootstrap, seed),
 * then the panel handle, which tells an original panel from a recoded one.
 */
const SETTING_KEYS = [
  "outcome_var",
  "xformla_vars",
  "control_group",
  "anticipation",
  "est_method",
  "cluster_var",
  "weights_var",
  "base_period",
  "min_e",
  "max_e",
  "bstrap",
  "cband",
  "boot",
  "nboot",
  "seed",
  "panel_id",
] as const;

/** Estimator cell of a skipped grid row that names no estimator of its own. */
const NO_ESTIMATOR = "—";

const STATUSES: readonly SpecificationStatus[] = ["ok", "error", "skipped"];

function asObject(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : {};
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The settings a call sent to R, e.g. "outcome_var=lemp; cluster_var=state". */
export function describeSettings(params: JsonObject): string {
  const parts = SETTING_KEYS.flatMap((key) => {
    const value = params[key];
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value.length > 0 ? [`${key}=${value.map(String).join("+")}`] : [];
    return [`${key}=${String(value)}`];
  });
  return parts.length > 0 ? parts.join("; ") : "package defaults";
}

function envelopeRow(call: RecordedCall, estimator: string, specification: string, envelope: unknown): SpecificationRow {
  const overall = asObject(asObject(envelope).overall);
  return {
    call: call.seq,
    tool: call.tool,
    estimator,
    specification,
    status: "ok",
    att: asNumber(overall.att),
    se: asNumber(overall.se),
    ci_lower: asNumber(overall.ci_lower),
    ci_upper: asNumber(overall.ci_upper),
    n_units: asNumber(asObject(asObject(envelope).metadata).n_units),
    note: null,
  };
}

function failedRow(call: RecordedCall, estimator: string, specification: string, note: string): SpecificationRow {
  return {
    call: call.seq,
    tool: call.tool,
    estimator,
    specification,
    status: "error",
    att: null,
    se: null,
    ci_lower: null,
    ci_upper: null,
    n_units: null,
    note,
  };
}

const fromEstimate: Extractor = (call) => [
  envelopeRow(call, asText(call.params.estimator) ?? "unknown", describeSettings(call.params), call.result),
];

const fromDrdid: Extractor = (call) => [envelopeRow(call, "drdid", describeSettings(call.params), call.result)];

const fromCompare: Extractor = (call) => {
  const result = asObject(call.result);
  const envelopes = asObject(result.envelopes);
  const errors = asObject(result.errors);
  const settings = describeSettings(call.params);
  const estimators = Array.isArray(call.params.estimators) ? call.params.estimators.map(String) : [];
  return estimators.map((estimator) =>
    estimator in envelopes
      ? envelopeRow(call, estimator, settings, envelopes[estimator])
      : failedRow(call, estimator, settings, asText(errors[estimator]) ?? "no result returned"),
  );
};

const fromRobustness: Extractor = (call) => {
  const rows = asObject(call.result).rows;
  const base = `base: ${describeSettings(call.params)}`;
  return (Array.isArray(rows) ? rows : []).map((value) => {
    const row = asObject(value);
    const status = STATUSES.find((s) => s === row.status) ?? "error";
    return {
      call: call.seq,
      tool: call.tool,
      estimator: asText(row.estimator) ?? (status === "skipped" ? NO_ESTIMATOR : asText(call.params.estimator) ?? ""),
      specification: row.dimension === "base" ? base : (asText(row.change) ?? "unlabelled row"),
      status,
      att: asNumber(row.att),
      se: asNumber(row.se),
      ci_lower: asNumber(row.ci_lower),
      ci_upper: asNumber(row.ci_upper),
      n_units: asNumber(row.n_units),
      note: asText(row.message),
    };
  });
};

const EXTRACTORS: Readonly<Record<string, Extractor>> = {
  estimate: fromEstimate,
  compare_estimators: fromCompare,
  drdid: fromDrdid,
  robustness: fromRobustness,
};

/** One row per specification the session's estimation calls ran, in call order. */
export function specificationRows(calls: readonly RecordedCall[]): readonly SpecificationRow[] {
  return calls.flatMap((call) => EXTRACTORS[call.method]?.(call) ?? []);
}

// Four significant digits, without exponent notation for ordinary values.
function formatNumber(value: number | null): string {
  return value === null ? "" : String(Number(value.toPrecision(4)));
}

// Counts are printed in full: four significant digits would turn 12345 units into 12350.
function formatCount(value: number | null): string {
  return value === null ? "" : String(value);
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function tableLine(row: SpecificationRow): string {
  const ci = row.ci_lower === null || row.ci_upper === null
    ? ""
    : `[${formatNumber(row.ci_lower)}, ${formatNumber(row.ci_upper)}]`;
  const status = row.note === null ? row.status : `${row.status}: ${row.note}`;
  const cells = [
    String(row.call), row.tool, row.estimator, row.specification,
    formatNumber(row.att), formatNumber(row.se), ci, formatCount(row.n_units), status,
  ];
  return `| ${cells.map(cell).join(" | ")} |`;
}

/** specifications.md: the log as a Markdown table. */
export function renderSpecifications(rows: readonly SpecificationRow[]): string {
  const ran = rows.filter((row) => row.status === "ok").length;
  const intro = rows.length === 0
    ? ["No estimation tool ran in this session."]
    : [
        `The session's estimation tools ran ${rows.length} specification(s), ${ran} with an estimate, listed in`,
        "the order they ran. A report presents one of them as the main result; this log shows the others.",
        "A call that returned an error was not recorded and is not listed; an estimator that a comparison",
        "or a robustness grid could not run is listed with its reason. Call numbers match calls.json.",
        "",
        "| Call | Tool | Estimator | Specification | ATT | SE | 95% CI | Units | Status |",
        "|---:|---|---|---|---:|---:|---|---:|---|",
        ...rows.map(tableLine),
      ];
  return ["# Specifications estimated in this session", "", ...intro, ""].join("\n");
}
