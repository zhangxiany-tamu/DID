#!/usr/bin/env node
// ## Contents
// - [Setup](#setup)
// - [Estimator checks](#estimator-checks)
//
// Broader smoke: run did_estimate with each of the five estimators on the
// mpdta fixture and assert each produces a finite overall ATT + non-empty
// event study. Complements scripts/smoke-test.mjs which only exercises CS.
// Exits 0 on success, 1 on any failure.

// ## Setup
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { startMcpClient } from "./lib/mcp-client.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
// DID_MCP_SERVER points the smoke test at another build (default: mcp/dist).
const SERVER = process.env.DID_MCP_SERVER || resolve(__dirname, "..", "dist", "index.js");
const FIXTURE = resolve(__dirname, "..", "test", "fixtures", "mpdta.csv");
const OVERALL_TIMEOUT_MS = 240_000;
const REQUEST_TIMEOUT_MS = 90_000;

// Overall ATT on did::mpdta from direct package calls (did 2.3.0, fixest
// 0.13.2, didimputation 0.5.0, did2s 1.2.0, staggered 1.2.2) with the MCP's
// defaults: CS aggte(type = "simple") with not-yet-treated controls, SA
// summary(agg = "ATT"), BJS and did2s static ATT, staggered "simple".
const REFERENCE_ATT = Object.freeze({
  cs: -0.039764, sa: -0.039951, bjs: -0.047710, did2s: -0.047710, staggered: -0.047054,
});
const ATT_TOLERANCE = 0.001;
// Estimators whose event-study covariance is diag(se^2) (no full VCOV exposed).
const DIAGONAL_FALLBACK = Object.freeze(["bjs", "staggered"]);
// mpdta cohorts 2004/2006/2007 over 2003-2007: keeping every cohort spans e = -4..3.
const MPDTA_EVENT_SPAN = Object.freeze([-4, 3]);

if (!existsSync(SERVER)) {
  console.error("FAIL: dist/index.js missing — run `npm run build` first");
  process.exit(1);
}
if (!existsSync(FIXTURE)) {
  console.error("FAIL: fixture missing:", FIXTURE);
  process.exit(1);
}

let client = null;
let timedOut = false;

const overall = setTimeout(async () => {
  timedOut = true;
  console.error(`FAIL: overall timeout (${OVERALL_TIMEOUT_MS / 1000}s)`);
  await client?.close();
  process.exit(1);
}, OVERALL_TIMEOUT_MS);

async function callTool(name, args) {
  return client.callTool(name, args);
}

function eventTimes(payload) {
  return (payload.event_study ?? []).map((row) => row.event_time).filter(Number.isFinite);
}

// ## Estimator checks
(async () => {
  try {
    client = await startMcpClient({ serverPath: SERVER, name: "smoke-estimators", echoStderr: true,
      requestTimeoutMs: REQUEST_TIMEOUT_MS });

    const load = await callTool("did_load_panel", {
      path: FIXTURE,
      id_var: "countyreal",
      time_var: "year",
      treat_timing_var: "first.treat",
      treat_var: "treat",
      outcome_var: "lemp",
    });
    if (load.handle !== "panel_1") {
      throw new Error(`expected panel_1, got ${load.handle}`);
    }

    const estimators = ["cs", "sa", "bjs", "did2s", "staggered"];
    const results = [];

    for (const est of estimators) {
      const payload = await callTool("did_estimate", {
        panel_id: "panel_1",
        estimator: est,
        outcome_var: "lemp",
      });
      const att = payload.overall?.att;
      const n_events = payload.event_study?.length ?? 0;
      const n_warnings = Array.isArray(payload.warnings) ? payload.warnings.length : 0;
      console.log(
        `OK ${est.padEnd(9)} ATT=${att?.toFixed(4) ?? "NA"} events=${n_events} warnings=${n_warnings} handle=${payload.handle}`,
      );

      if (typeof att !== "number" || !isFinite(att)) {
        throw new Error(`${est}: overall.att is not finite (got ${att})`);
      }
      if (Math.abs(att - REFERENCE_ATT[est]) > ATT_TOLERANCE) {
        throw new Error(`${est}: overall.att ${att} differs from the direct-package value ${REFERENCE_ATT[est]}`);
      }
      if (est === "did2s") {
        const times = eventTimes(payload);
        if (Math.min(...times) > MPDTA_EVENT_SPAN[0] || Math.max(...times) < MPDTA_EVENT_SPAN[1]) {
          throw new Error(`did2s: event study spans ${Math.min(...times)}..${Math.max(...times)}; ` +
            `expected every cohort (${MPDTA_EVENT_SPAN.join("..")})`);
        }
      }
      // staggered's overall ATT is the "simple" estimand; event study may be
      // empty if the panel's natural event range was degenerate. All OTHER
      // estimators must produce a non-empty event study on mpdta.
      if (est !== "staggered" && n_events === 0) {
        throw new Error(`${est}: expected non-empty event study, got 0 entries`);
      }
      if (!payload.handle || !payload.handle.startsWith("estimate_")) {
        throw new Error(`${est}: expected estimate_* handle, got ${payload.handle}`);
      }
      const packageName = { cs: "did", sa: "fixest", bjs: "didimputation", did2s: "did2s", staggered: "staggered" }[est];
      const provenance = payload.metadata?.packages?.find(p => p.name === packageName);
      if (!provenance?.installed || !provenance.version || !provenance.library || !provenance.path) {
        throw new Error(`${est}: missing actual estimator package provenance`);
      }

      // Extract event study and confirm the fallback flag is set correctly.
      const es = await callTool("did_extract_event_study", { estimate_id: payload.handle });
      const expected_fallback = DIAGONAL_FALLBACK.includes(est);
      if (Boolean(es.sigma_is_diagonal_fallback) !== expected_fallback) {
        throw new Error(
          `${est}: sigma_is_diagonal_fallback=${es.sigma_is_diagonal_fallback}, expected ${expected_fallback}`,
        );
      }
      if (est === "did2s") {
        const power = await callTool("did_power_analysis", {
          event_study_id: es.handle, target_powers: [0.5, 0.8],
        });
        if (!Array.isArray(power.detectable_slopes) || power.detectable_slopes.length !== 2 ||
            power.detectable_slopes.some(row => !Number.isFinite(row.slope))) {
          throw new Error("did2s: downstream power did not return both finite slopes");
        }
        const honest = await callTool("did_honest_sensitivity", {
          event_study_id: es.handle, Mbarvec: [0.5], max_pre_periods: 2, max_post_periods: 2,
        });
        if (!Array.isArray(honest.robust) || honest.robust.length === 0 ||
            honest.robust.some(row => !Number.isFinite(row.lb) || !Number.isFinite(row.ub) || row.lb > row.ub)) {
          throw new Error("did2s: downstream HonestDiD did not return finite ordered CI bounds");
        }
        const warnings = [...(power.warnings || []), ...(honest.warnings || [])];
        if (warnings.some(warning => /diagonal.fallback|ignor.{0,20}off.diagonal/i.test(String(warning)))) {
          throw new Error("did2s: downstream inference incorrectly reported diagonal covariance fallback");
        }
        console.log(`OK did2s downstream: slopes=${power.detectable_slopes.map(row => `${row.target_power}:${row.slope.toFixed(4)}`).join(",")} finite_CIs=${honest.robust.length}`);
      }
      results.push({ est, att, n_events, handle: payload.handle, es_handle: es.handle });
    }

    console.log("\nSummary of ATTs across estimators on mpdta:");
    for (const r of results) {
      console.log(`  ${r.est.padEnd(9)} ${r.att.toFixed(4)} (reference ${REFERENCE_ATT[r.est].toFixed(4)})`);
    }
    // BJS and did2s are both imputation estimators; their static ATTs coincide.
    const bjs = results.find((r) => r.est === "bjs").att;
    const did2s = results.find((r) => r.est === "did2s").att;
    if (Math.abs(bjs - did2s) > 1e-4) {
      throw new Error(`static ATT mismatch: bjs=${bjs}, did2s=${did2s}`);
    }

    console.log("\nALL 5 ESTIMATORS PASS");
    clearTimeout(overall);
    await client.close();
    process.exit(0);
  } catch (e) {
    if (!timedOut) {
      console.error("FAIL:", e.message);
      clearTimeout(overall);
      await client?.close();
      process.exit(1);
    }
  }
})();
