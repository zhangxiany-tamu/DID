# DID Method Matrix

This file defines which workflows this repo defends most aggressively and which ones are secondary.

## Bucket Definitions

| Bucket | Meaning |
|---|---|
| `first_class` | Core workflow. Keep routing, examples, and troubleshooting current. |
| `caveated` | Supported, but version-sensitive, niche, or dependent on special assumptions. |
| `legacy_or_niche` | Useful in narrow cases, but not part of the default path. |
| `out_of_scope` | Not a near-term priority for this skill repo. |

## Priority Definitions

| Priority | Meaning |
|---|---|
| `P0` | Validate regularly and keep ready for real user workflows. |
| `P1` | Maintain as secondary coverage; revisit when failures or demand justify it. |
| `P2` | Keep documented, but do not spend major maintenance effort unless priorities change. |

## Matrix

The **MCP Tool** column names the `did_*` tool that covers this workflow when the companion `did-mcp` server is registered. See `SKILL.md` → "Execution Mode: Tools vs. Code-gen". An em-dash means the workflow is code-gen-only today.

| Workflow family | Package(s) | Bucket | Priority | MCP Tool | Notes |
|---|---|---|---|---|---|
| Treatment profiling and rollout visualization | `panelView` | `first_class` | `P0` | `did_load_panel`, `did_check_panel`, `did_profile_design`, `did_plot_rollout`, `did_recode_never_treated` | Step 1 entry point for almost every real analysis. |
| TWFE pathology diagnostics | `bacondecomp`, `TwoWayFEWeights` | `first_class` | `P0` | `did_diagnose_twfe` | Core guardrail for staggered adoption. |
| Main staggered ATT workflow | `did` | `first_class` | `P0` | `did_estimate` (estimator=`cs`) | Default general-purpose estimator. `base_period` defaults to `"universal"`; pass `seed` for reproducible bootstrap draws. With an unbalanced panel, `did` drops units missing any period unless `allow_unbalanced_panel = TRUE`. CRAN 2.5.x adds clustered SEs without the bootstrap (not yet validated). |
| Fast event-study workflow | `fixest` | `first_class` | `P0` | `did_estimate` (estimator=`sa`) | Main route into `pretrends` and `HonestDiD`. Avoid `fixest` 0.14.0-0.14.1, whose `vcov()` does not return a plain matrix. |
| Two-stage comparison workflow | `did2s` | `first_class` | `P0` | `did_estimate` (estimator=`did2s`) | Important fallback and robustness path. `overall` is the static ATT. |
| Imputation workflow | `didimputation` | `first_class` | `P0` | `did_estimate` (estimator=`bjs`) | High-value comparison; does not need a balanced panel. `overall` is the static ATT. |
| Random-timing / alternative aggregation checks | `staggered` | `first_class` | `P0` | `did_estimate` (estimator=`staggered`) | Comparison estimator that assumes random adoption timing. Rejects covariates. CRAN archival risk: check issues must be fixed before 2027-01-09. |
| Multi-estimator comparison | (any subset of above) | `first_class` | `P0` | `did_compare_estimators`, `did_extract_event_study` | Round-trips a panel through multiple estimators and returns a comparison table + per-estimator envelopes. Covariates (`xformla_vars`) work for cs, sa, did2s, and bjs. |
| Power analysis | `pretrends` | `first_class` | `P0` | `did_power_analysis` | Required to interpret non-significant pre-trends responsibly. The tool has no `alpha` argument. GitHub-only and dormant since early 2024. |
| Sensitivity analysis | `HonestDiD` | `first_class` | `P0` | `did_honest_sensitivity` | Core inference layer after event-study estimation. `target` defaults to `"post_average"` (`"first_post"` or a custom `l_vec` also work). `breakdown_M` is the largest tested M whose robust CI excludes zero; read it with `breakdown_censored` and `significant_original`. |
| Doubly robust covariate-aware ATT | `DRDID` | `caveated` | `P1` | `did_drdid` | Important, but not the default entry path for most users. |
| Extended TWFE | `etwfe` | `caveated` | `P1` | — | Absorbing treatment only; pre-treatment leads need `cgroup = "never"`. Not the primary recommendation. |
| Reversible / non-binary / continuous treatment | `DIDmultiplegtDYN` | `caveated` | `P1` | — | Call `did_multiplegt_dyn()` directly; `continuous =` handles continuous period-one doses. `DIDmultiplegt` 2.0.0 is only a dispatcher (`mode = "dyn"`, `"had"`, `"old"`). |
| Reversible binary treatment, factor-model imputation | `fect` | `caveated` | `P1` | — | Placebo, carryover, and equivalence tests. `fect_sens()` needs the GitHub-only `HonestDiDFEct`. |
| No untreated units (heterogeneous adoption) | `DIDHAD` | `caveated` | `P1` | — | One adoption date; relies on quasi-untreated units with doses near zero. |
| Continuous dose with staggered adoption | `contdid` | `caveated` | `P1` | — | `ATT(d)` and `ACRT(d)`; use 0.1.3 or later. No covariates or unbalanced panels yet. |
| Triple differences | `triplediff` | `caveated` | `P1` | — | Doubly robust DDD, two periods or staggered; never-enabled groups coded 0 or `Inf`. |
| Synthetic-control hybrids | `gsynth`, `synthdid` | `caveated` | `P1` | — | Useful when parallel trends is implausible or adoption is block-like. `gsynth` wraps `fect` and refuses reversible treatment; `synthdid` is GitHub-only, and with one treated unit only placebo SEs work. |
| Functional-form testing | `YatchewTest` | `legacy_or_niche` | `P2` | — | Keep documented, but do not center maintenance on it. Read the p-value from `result$results[, "p-value"]`. |
| Event-study bands, distributional effects, matching | `eventstudyr`, `qte`, `PanelMatch` | `legacy_or_niche` | `P2` | — | Mentioned in the advanced-methods guide; no doc set until a real workflow needs one. |
| Generic balance or support tooling | `cobalt` and similar helpers | `out_of_scope` | `P2` | — | Mention inline when needed; do not build a full package-doc set. |
| Event-study / sensitivity plotting | `ggplot2`, `ggdid`, `iplot` | `first_class` | `P0` | `did_plot` | Auto-picks event-study vs. HonestDiD robust-CI plot from the source handle. |
| Narrative / session summary | (n/a) | `first_class` | `P0` | `did_report` | Markdown roll-up across every handle in the current session. |
| Runtime health check | (n/a) | `first_class` | `P0` | `did_ping` | Verifies MCP server, R bridge, R version, and jsonlite round-trip before tool-aware workflow execution. |
| Session / handle management | (n/a) | `first_class` | `P0` | `did_session` | list / inspect / drop / status; no code-gen analogue. |

## Operating Rules

- Default recommendations should come from `P0` / `first_class` rows.
- Promote a `P1` method only when a real workflow repeatedly needs it.
- If a `P0` workflow breaks, update `BACKLOG.md` and `VALIDATION_RUNBOOK.md` before broadening scope elsewhere.
- Keep package docs flexible, but keep step-guide routing aligned with this matrix.
