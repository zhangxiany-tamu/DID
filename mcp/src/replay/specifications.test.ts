import { describe, expect, it } from "vitest";
import type { RecordedCall } from "../types.js";
import { describeSettings, renderSpecifications, specificationRows } from "./specifications.js";

function call(seq: number, tool: string, method: string, params: Record<string, unknown>, result: unknown): RecordedCall {
  return { seq, tool, method: method as RecordedCall["method"], params, handlesCreated: [], result, inputs: [] };
}

const envelope = (att: number, se: number, nUnits = 500) => ({
  overall: { att, se, ci_lower: att - 1.96 * se, ci_upper: att + 1.96 * se, pvalue: 0.02 },
  metadata: { n_units: nUnits },
});

describe("describeSettings", () => {
  it("lists the settings sent, in a fixed order, and skips empty ones", () => {
    expect(
      describeSettings({ cluster_var: "state", outcome_var: "lemp", xformla_vars: ["lpop", "x"], panel_id: "p" }),
    ).toBe("outcome_var=lemp; xformla_vars=lpop+x; cluster_var=state; panel_id=p");
    expect(describeSettings({ xformla_vars: [] })).toBe("package defaults");
  });

  it("keeps the inference settings that change a standard error, and the panel", () => {
    expect(describeSettings({ outcome_var: "y", bstrap: false, cband: false, seed: 7, panel_id: "panel_2" }))
      .toBe("outcome_var=y; bstrap=false; cband=false; seed=7; panel_id=panel_2");
    expect(describeSettings({ boot: true, nboot: 199 })).toBe("boot=true; nboot=199");
  });
});

describe("specificationRows", () => {
  it("lists every estimation call in order and ignores other tools", () => {
    const rows = specificationRows([
      call(1, "did_load_panel", "load_panel", { path: "x.csv" }, {}),
      call(2, "did_estimate", "estimate", { estimator: "cs", outcome_var: "lemp" }, envelope(-0.04, 0.012)),
      call(3, "did_compare_estimators", "compare_estimators",
        { estimators: ["sa", "staggered"], outcome_var: "lemp" },
        { envelopes: { sa: envelope(-0.041, 0.011) }, errors: { staggered: "takes no covariates" } }),
      call(4, "did_drdid", "drdid", { outcome_var: "lemp" }, envelope(-0.03, 0.02, 400)),
    ]);
    expect(rows.map((r) => [r.call, r.estimator, r.status])).toEqual([
      [2, "cs", "ok"],
      [3, "sa", "ok"],
      [3, "staggered", "error"],
      [4, "drdid", "ok"],
    ]);
    expect(rows[0]).toMatchObject({ att: -0.04, se: 0.012, n_units: 500, specification: "outcome_var=lemp" });
    expect(rows[2].note).toBe("takes no covariates");
  });

  it("turns each robustness row into a specification, the base with its settings", () => {
    const rows = specificationRows([
      call(5, "did_robustness", "robustness", { estimator: "cs", outcome_var: "lemp", cluster_var: "state" }, {
        rows: [
          { dimension: "base", change: "base specification", estimator: "cs", status: "ok", att: -0.041, se: 0.018 },
          { dimension: "anticipation", change: "anticipation = 1 (base: 0)", estimator: "cs", status: "ok",
            att: -0.045, se: 0.04, n_units: 500 },
          { dimension: "estimator", change: "estimator = staggered", status: "skipped",
            message: "staggered takes no covariates." },
        ],
      }),
    ]);
    expect(rows.map((r) => [r.specification, r.status])).toEqual([
      ["base: outcome_var=lemp; cluster_var=state", "ok"],
      ["anticipation = 1 (base: 0)", "ok"],
      ["estimator = staggered", "skipped"],
    ]);
    // A skipped row names its own estimator when R gives one, never the base's.
    expect(rows[2]).toMatchObject({ estimator: "—", att: null, note: "staggered takes no covariates." });
    const [named] = specificationRows([call(6, "did_robustness", "robustness", { estimator: "cs" }, {
      rows: [{ dimension: "estimator", change: "estimator = staggered", estimator: "staggered", status: "skipped",
        message: "staggered takes no covariates." }],
    })]);
    expect(named.estimator).toBe("staggered");
  });

  it("reads the string NA that R sends for a missing number as empty", () => {
    const [row] = specificationRows([
      call(1, "did_estimate", "estimate", { estimator: "sa" }, { overall: { att: "NA", se: "NA" } }),
    ]);
    expect(row).toMatchObject({ att: null, se: null, ci_lower: null });
  });
});

describe("renderSpecifications", () => {
  it("renders a table with four significant digits and escaped cells", () => {
    const text = renderSpecifications(specificationRows([
      call(2, "did_estimate", "estimate", { estimator: "cs", outcome_var: "a|b" }, envelope(-0.041423, 0.0000456)),
    ]));
    expect(text).toContain("| 2 | did_estimate | cs | outcome_var=a\\|b | -0.04142 | 0.0000456 |");
    expect(text).toContain("1 specification(s), 1 with an estimate");
  });

  it("prints unit counts in full", () => {
    const text = renderSpecifications(specificationRows([
      call(3, "did_estimate", "estimate", { estimator: "sa" }, envelope(0.5, 0.1, 123456)),
    ]));
    expect(text).toMatch(/\| 123456 \| ok \|$/m);
  });

  it("says so when no estimation tool ran", () => {
    expect(renderSpecifications([])).toContain("No estimation tool ran in this session.");
  });
});
