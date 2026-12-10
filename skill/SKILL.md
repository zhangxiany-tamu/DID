---
name: did-analysis
description: >
  Modern difference-in-differences (DiD) analysis in R, following the 5-step
  workflow of Roth et al. (2023): treatment-structure profiling, TWFE
  diagnostics (Bacon decomposition, negative weights), heterogeneity-robust
  estimators (Callaway–Sant'Anna, Sun–Abraham, BJS imputation, Gardner
  two-stage, staggered), pre-trend power analysis, and HonestDiD sensitivity
  analysis. Use when the user asks about DiD or diff-in-diff estimation, event
  studies, staggered adoption or rollout, parallel trends or pre-trend tests,
  TWFE bias, Goodman-Bacon decomposition, HonestDiD breakdown values, pre-trend
  power, or the did, fixest sunab, did2s, didimputation, staggered, pretrends,
  or HonestDiD R packages. Also use it to route reversible, continuous-dose,
  no-untreated-unit, triple-difference, or synthetic-control designs
  (DIDmultiplegtDYN, fect, contdid, DIDHAD, triplediff, synthdid).
metadata:
  author: Xianyang Zhang
  version: "2.2.0"
  category: statistics
  tags: "causal-inference, difference-in-differences, econometrics, event-study, R"
---

## Contents

- [Progressive Disclosure](#progressive-disclosure)
- [When To Use This Skill](#when-to-use-this-skill)
- [Execution Mode: Tools vs. Code-gen](#execution-mode-tools-vs-code-gen)
- [Start Here](#start-here)
- [The 5-Step Workflow](#the-5-step-workflow)
  - [Step 1: Assess Treatment Structure](#step-1-assess-treatment-structure)
  - [Step 2: Diagnose TWFE Problems](#step-2-diagnose-twfe-problems)
  - [Step 3: Choose and Run Robust Estimators](#step-3-choose-and-run-robust-estimators)
  - [Step 4: Power Analysis for Pre-Trends](#step-4-power-analysis-for-pre-trends)
  - [Step 5: Sensitivity Analysis and Inference](#step-5-sensitivity-analysis-and-inference)
- [High-Level Routing Rules](#high-level-routing-rules)
- [Default Recommendations](#default-recommendations)
- [Method Selection Heuristics](#method-selection-heuristics)
- [Key Warnings at Each Step](#key-warnings-at-each-step)
- [Common Data Coding Gotchas](#common-data-coding-gotchas)
- [Reference Map](#reference-map)

# Modern Difference-in-Differences Analysis Skill

## Progressive Disclosure

Load only what the user needs:

1. **`SKILL.md`**: Always load first. It provides trigger conditions, routing logic, and the high-level workflow.
2. **Step guides** (`references/did-step-{1-5}-*.md`): Load the current step's guide as the source of truth for execution details.
3. **Advanced methods** (`references/did-advanced-methods.md`): Load when treatment is non-binary, reversible, continuous, or otherwise outside the core binary absorbing workflow.
4. **Package guidance**: Use [the package index](references/package-index.md) to select a quick start. For version-specific arguments, read installed help with `Rscript scripts/package-doc.R PACKAGE TOPIC` from this skill directory; omit `TOPIC` to list available topics.
5. **Package notes** (`references/packages/*-additional.md`): Curated caveats and version notes beside each quick start. Copied package manuals were retired; see [package maintenance](PACKAGE_MAINTENANCE.md) for provenance checks.
6. **Troubleshooting** (`references/did-troubleshooting.md`): Load when installs fail, estimators error, or post-estimation objects are malformed.

Do not load the whole repo by default. Keep context small and step-specific.

## When To Use This Skill

Use this skill when the user needs help with:

- Difference-in-Differences design or estimation in R
- Staggered treatment adoption
- Event-study design or interpretation
- TWFE diagnostics such as Bacon decomposition or negative weights
- Choosing among `did`, `fixest`, `did2s`, `didimputation`, or `staggered`
- `pretrends` power analysis
- `HonestDiD` sensitivity analysis
- Routing non-binary, continuous, reversible, no-untreated-unit, or triple-difference designs to the right alternative method

Do not rely on this skill alone for:

- Generic R package development or system administration
- Non-DiD causal designs that need a different workflow
- Running code inside this repo; all code blocks here are reference templates

## Execution Mode: Tools vs. Code-gen

This skill has two execution paths. Pick once at the start of the session based on which tools are registered, and stay consistent.

**Tool-aware path (preferred when `did_*` tools are in your tool list).** The companion `did-mcp` server exposes the 5-step workflow as agent-callable tools. If you see `did_ping`, `did_load_panel`, `did_estimate`, etc. in your tool list, USE THEM instead of writing R code for the user to paste. The tools return structured JSON, maintain handles across calls (`panel_1`, `estimate_1`, `event_study_1`, …), and let you drive the whole workflow without the user needing an R console open.

**Code-gen fallback (when tools are absent).** Emit R code blocks that the user runs locally. Every step guide includes reference recipes. When an API differs or an argument is uncertain, check the installed package help before adapting the recipe.

### Detection

Before Step 1, check whether `did_ping` is available. If the tool call round-trips an R version and a bridge PID, you are in tool-aware mode. If the tool does not exist, fall through to code-gen. Mixing the two paths mid-session creates confusing references — pick one and stay there.

### Workflow → tool map

| Workflow step | Tool-aware path | Code-gen fallback |
|---|---|---|
| Runtime check | `did_ping` → R version, bridge PID, package provenance, and `setup` (`ready`, `missing_required`, `install_command`; show the user `install_command` when `ready` is false) | `Rscript scripts/package-status.R` |
| Load panel (csv or parquet) | `did_load_panel` → returns `panel_N` handle | `read.csv` / `arrow::read_parquet` |
| Integrity checks | `did_check_panel` → structured report | Six `check_*` function bodies in step-1 guide |
| Design profile | `did_profile_design` → returns `design_profile_N` handle, with `assignment_levels` and `assignment_note` when treatment was assigned above the unit | `profile_did_design()` in step-1 guide |
| Never-treated recode | `did_recode_never_treated` → new `panel_M` | `recode_never_treated()` in step-1 guide |
| Rollout plot | `did_plot_rollout` → `plot_N` handle (PNG path) | `panelView::panelview()` |
| TWFE diagnostics (Step 2) | `did_diagnose_twfe` → `twfe_diagnostic_N` | `bacondecomp::bacon` + `TwoWayFEWeights::twowayfeweights` |
| Estimate (Step 3) | `did_estimate` with estimator ∈ {cs, sa, bjs, did2s, staggered} → `estimate_N`; CS `base_period` defaults to `"universal"`; pass `seed` for reproducible bootstrap draws; covariates (`xformla_vars`) work for cs, sa, did2s, and bjs, and staggered rejects them | Per-package bodies in step-3 guide |
| Compare estimators | `did_compare_estimators` → envelopes + wide table | Loop over estimators manually |
| Robustness grid | `did_robustness` on the main specification → one row per changed choice (other estimators; cs `control_group`, `anticipation`, `est_method`; without covariates; unit vs assignment-level clusters; `drop_cohort` on request) + `summary`; no handle | One `att_gt` call per change (step-3 guide, Robustness Grid) |
| Extract event study | `did_extract_event_study` → `event_study_N` with `{betahat, sigma, tVec}`; pass `min_e` / `max_e` to trim long event windows before Step 4/5 | `HonestDiD:::sunab_beta_vcv` / `aggte(type="dynamic")` |
| Power analysis (Step 4) | `did_power_analysis` → `power_result_N`; optional `target` and `seed`; each detectable `slope` (outcome units per period) carries `implied_bias` and `bias_ratio` for the target; no `alpha` argument | `pretrends::slope_for_power()` |
| HonestDiD sensitivity (Step 5) | `did_honest_sensitivity` → `honest_result_N`; `target` defaults to `"overall_att"` (post effects weighted by treated units; `"post_average"`, `"first_post"` or a custom `l_vec` also work); returns `target_estimate`, `target_se` and `notes` (read the notes: thin clusters, fixed-weight SE); `breakdown_M` is the largest tested M whose robust CI excludes zero, read with `breakdown_censored` and `significant_original` | `createSensitivityResults_relativeMagnitudes()` |
| DRDID (covariate DiD) | `did_drdid` → `estimate_N` | `DRDID::drdid()` |
| Event-study / sensitivity plot | `did_plot` (auto-picks kind from source handle) | `ggdid`, `iplot`, `createSensitivityPlot_relativeMagnitudes` |
| Narrative summary | `did_report` → markdown across every handle in the session | Manual write-up |
| Session management | `did_session` (list / inspect / drop / status) | n/a |
| Replay export | `did_export_replay` → agent-free folder; `Rscript analysis.R` reruns it and prints `REPLAY MATCH` or `REPLAY MISMATCH`. Call it at the end with a durable absolute `dir`; data are copied only with `include_data` | n/a |

### Rules in tool-aware mode

1. **Don't emit R code blocks for steps a tool covers.** Call the tool and paraphrase the JSON response in prose.
2. **Reuse handles across calls.** Once `did_load_panel` returns `panel_1`, every later call references `panel_id="panel_1"` instead of re-loading.
3. **Trust the standardized envelope.** `did_estimate` / `did_compare_estimators` return a consistent `{overall, event_study, metadata, handle}` shape; interpret that rather than parsing raw R objects. For `bjs` and `did2s`, `overall` is the package's static ATT, not an average of event-study horizons.
4. **Always read the `warnings` array on every tool response.** Diagonal-fallback sigma, skipped sub-computations, T/cohort < 3, non-PSD VCOV, and other caveats surface there; propagate them to the user's reading of the result.
5. **Fall back to code-gen for capabilities the MCP doesn't expose yet.** Not every step guide code block has a tool — e.g., CS compositional diagnostics, wild-cluster bootstrap, and the advanced methods for reversible/continuous treatment. When you need something outside the table above, generate R code from the step guide.
6. **Cluster at the assignment level.** After `did_profile_design`, if `assignment_note` is present, pass that column as `cluster_var` to every `did_estimate` / `did_compare_estimators` / `did_robustness` call and tell the user you did. Report the treated-cluster counts (`metadata.clusters`) and relay any few-cluster or event-time cautions; `staggered` cannot cluster.
7. **Fix the main specification before `did_robustness`.** Pass every argument of the main estimate, check that row 1 reproduces it, and report the rows in full as sensitivity; never pick the headline estimate from the grid. Compare a row with `same_target: false` (a cohort left out, or lost to anticipation) with an estimate for the same cohorts, not with the main estimate.
8. **Prefer `did_extract_event_study` before Step 4 / Step 5.** Both `did_power_analysis` and `did_honest_sensitivity` consume the canonical `event_study` handle; feeding them raw estimate handles is an error. For `did2s`, extraction retains the full covariance matrix aligned by coefficient names; do not reconstruct it from standard errors alone.

### Canonical route in tool-aware mode

```text
did_load_panel → did_check_panel → did_profile_design
                 ├─ CANONICAL route → did_estimate (cs)
                 │                 → did_robustness  (one change per row)
                 │                 → did_extract_event_study
                 │                 → did_power_analysis / did_honest_sensitivity
                 └─ STAGGERED route → did_diagnose_twfe
                                   → did_estimate (primary) [+ did_compare_estimators]
                                   → did_robustness  (one change per row)
                                   → did_extract_event_study
                                   → did_power_analysis
                                   → did_honest_sensitivity
                                   → did_plot  (on event_study or honest_result)
                                   → did_report  (optional narrative)
                                   → did_export_replay  (durable absolute dir)
```

When the tools do not appear in your tool list, use code-gen. MCP registration is managed separately by the client; installed-help lookup remains available without MCP.

## Start Here

Before recommending any estimator, confirm the minimum design facts:

1. Panel identifiers exist: unit ID and time variable.
2. The outcome is numeric and measured at the unit-time level.
3. Treatment timing or treatment intensity is defined clearly.
4. The user can state whether treatment is binary vs. non-binary and absorbing vs. reversible.
5. The user has enough variation: more than one cohort, never-treated or not-yet-treated observations, or a justified alternative design.
6. The user can describe the treatment level relative to the unit level, especially for state-treatment/county-outcome panels.

Fast routing tree:

```text
Is treatment staggered across units?
├─ NO
│  ├─ Canonical 2x2 or single adoption date -> standard DiD is acceptable.
│  ├─ Every unit treated with varying doses -> DIDHAD (advanced methods).
│  └─ Block treatment for one treated aggregate -> consider synthdid / fect.
└─ YES
   ├─ Binary and absorbing?
   │  ├─ YES -> Run the core 5-step workflow.
   │  └─ NO  -> Advanced methods: DIDmultiplegtDYN, fect, contdid.
   └─ Unsure -> Step 1 first. Never pick an estimator before profiling the design.
```

## The 5-Step Workflow

### Step 1: Assess Treatment Structure

Load: `references/did-step-1-treatment-structure.md`

Goal:

- Classify the design before diagnostics or estimation.
- Decide whether the user stays on the core binary absorbing pipeline or must route to advanced methods.
- Catch multilevel treatment structure, timing problems, already-treated units, reversals, and unbalanced-panel constraints early.

Expected output:

- A design label such as canonical 2x2, staggered binary absorbing, multilevel treatment, non-binary/continuous, or reversible treatment.
- A recommended next step: continue to Step 2 or jump to `did-advanced-methods.md`.

### Step 2: Diagnose TWFE Problems

Load: `references/did-step-2-diagnostics.md`

Use this step when the design is staggered, binary, and absorbing and TWFE is still on the table.

Core diagnostics:

- `bacondecomp` for forbidden-comparison weight
- `TwoWayFEWeights` for negative-weight share

Expected output:

- A severity label: `SEVERE`, `MODERATE`, `MILD`, or `MINIMAL`
- A recommendation on whether TWFE should be abandoned, treated only as a comparison, or used cautiously

### Step 3: Choose and Run Robust Estimators

Load: `references/did-step-3-estimation.md`

Use this step for staggered, binary, absorbing treatment after Step 1 confirms the core pipeline.

Core estimator menu:

| Package | Function | Best Default Use |
|---|---|---|
| `did` | `att_gt()` + `aggte()` | General-purpose primary estimator |
| `fixest` | `feols()` + `sunab()` | Fast event studies and plotting |
| `did2s` | `did2s()` | Fast two-stage fallback or comparison |
| `didimputation` | `did_imputation()` | Imputation logic and efficiency |
| `staggered` | `staggered()` | Random-timing and replication-style checks (CRAN archival risk: fixes due 2027-01-09) |

Expected output:

- One primary estimator path
- Zero or more comparison estimators for robustness
- A concrete event-study object or ATT object that can feed later inference steps

### Step 4: Power Analysis for Pre-Trends

Load: `references/did-step-4-power-analysis.md`

Use this step after a valid event-study path produces conformable `betahat`, `sigma`, and `tVec` objects.

Purpose:

- Quantify what kinds of pre-trend violations the data could actually detect
- Avoid overinterpreting a non-significant pre-trends test when power is weak

Default toolchain:

- `pretrends`
- `fixest` or `did` event-study output
- `HonestDiD:::sunab_beta_vcv` when using `sunab()` output

Expected output:

- Detectable linear-trend slope at 50% or 80% power
- How large that detectable trend is relative to `|ATT|`, as a power rating: excellent, good, moderate, or poor

### Step 5: Sensitivity Analysis and Inference

Load: `references/did-step-5-sensitivity-inference.md`

Use this step after Step 4 or whenever the user needs robust post-estimation inference rather than raw event-study coefficients alone.

Purpose:

- Convert estimator output into `betahat`, `sigma`, and `tVec`
- Run `HonestDiD` sensitivity analysis
- Integrate covariate-aware DiD inference through `DRDID` when appropriate

Expected output:

- HonestDiD intervals or breakdown-`M` interpretation, naming the target (the overall ATT, weighted by treated units, by default)
- A final evidence assessment, not just a plot

## High-Level Routing Rules

- **Binary absorbing staggered treatment**: stay on the core workflow and default to `did`, `fixest`, `did2s`, `didimputation`, and `staggered`.
- **Canonical 2x2 DiD**: standard DiD is acceptable; TWFE pathology diagnostics are usually not the bottleneck.
- **Non-binary, continuous, or reversible treatment**: route to `references/did-advanced-methods.md`. Call `DIDmultiplegtDYN` directly (`DIDmultiplegt` is only a dispatcher), using `continuous =` when every group starts at a different dose; use `fect` for reversible binary treatment and `contdid` for a fixed dose adopted at staggered dates.
- **No unit stays untreated**: one adoption date with doses near zero for some units routes to `DIDHAD`.
- **Group-level policy that only an eligible subgroup can take up**: triple differences with `triplediff`.
- **Block treatment with simultaneous adoption**: consider `synthdid` or `fect`; `gsynth` wraps `fect` and refuses reversible treatment.
- **Extended regression framing**: `etwfe` is an option for absorbing treatment only, but treat it as a caveated method rather than the default.
- **Functional form testing**: `YatchewTest` is niche and should not drive the core workflow.
- **Multilevel treatment structure**: if treatment varies at the state level but outcomes are measured at the county level, Step 1 must confirm how treatment timing is propagated and Step 3 must revisit clustering and interpretation.

## Default Recommendations

- If the user is unsure where to start, begin with Step 1 and `panelView`.
- If the design is standard staggered binary absorbing, default to `did` as the main ATT estimator.
- If the user needs a fast event study or clean plotting, pair `fixest::sunab()` with Step 4 and Step 5.
- If cohorts are small or Sun-Abraham is unstable, compare against `did` or `did2s`.
- If the user wants TWFE diagnostics, run both Bacon and negative-weight checks rather than only one.
- If pre-trends look weakly powered, report that explicitly before drawing comfort from non-significant leads.
- If treatment is reversible or non-binary, do not force it through the core staggered binary pipeline.

## Method Selection Heuristics

### By Treatment Pattern

- **Canonical 2x2 DiD**: standard DiD is usually acceptable; focus on design credibility, covariates, and inference.
- **Staggered adoption**: Step 2 diagnostics are mandatory and robust estimators should drive the final answer.
- **Complex non-binary or reversible treatment**: route to `DIDmultiplegtDYN`, `fect`, `contdid`, or `DIDHAD`; do not present the core staggered binary estimators as defaults.

### By Sample Size

- **Small panels**: power analysis and sensitivity analysis become more important because pre-trends tests can be weak.
- **Medium panels**: follow the standard workflow and compare at least two estimators when feasible.
- **Large panels**: `fixest` / Sun-Abraham is often the fastest event-study path, but speed does not replace diagnostics.

### By Priority

- **Speed**: start with `fixest::sunab()`, then compare against `did2s` or `did`.
- **Transparency and robustness**: start with `did`, then compare against `fixest`, `did2s`, or `staggered`.
- **Inference credibility**: prioritize event-study outputs that can feed cleanly into Step 4 and Step 5.

## Key Warnings at Each Step

1. **Assessment**: Never assume TWFE is valid until Step 1 confirms the treatment structure.
2. **Diagnostics**: Do not skip Step 2 in staggered adoption settings; large forbidden or negative weights are a substantive warning, not a cosmetic footnote.
3. **Estimation**: Different estimators target similar but not identical objects; large disagreements should be reported as model uncertainty.
4. **Power**: Non-significant pre-trends do not prove parallel trends; low power can make the pre-test uninformative.
5. **Sensitivity**: Do not stop at event-study plots when the design is controversial; Step 5 is part of the credibility argument.

## Common Data Coding Gotchas

| Estimator family | Never-treated coding | Main gotcha |
|---|---|---|
| `did` | `0` | `gname` cannot stay `NA`; with an unbalanced panel it drops every unit missing a period unless `allow_unbalanced_panel = TRUE`, which keeps them but uses noisier repeated cross-section estimators |
| `fixest::sunab()` | `Inf` | `NA` cohorts are silently dropped |
| `didimputation` | `0` | Normalize known never-treated values before fitting; an unbalanced panel is fine |
| `staggered` | `Inf` | Event-time setup must align with not-yet-treated logic |
| `DIDmultiplegtDYN` | explicit treatment variable | Build the treatment variable from timing only if treatment is actually binary |

When in doubt, open the relevant step guide first and the package quick start second.

## Reference Map

### Workflow files

| File | Use |
|---|---|
| `METHOD_MATRIX.md` | Support ledger: which methods a `did_*` tool runs and tests, and which are code generation only |
| `references/did-master-guide.md` | Condensed practitioner guide across the full 5-step workflow |
| `references/did-step-1-treatment-structure.md` | Design profiling and routing |
| `references/did-step-2-diagnostics.md` | TWFE diagnostics |
| `references/did-step-3-estimation.md` | Core robust estimators |
| `references/did-step-4-power-analysis.md` | `pretrends` power analysis |
| `references/did-step-5-sensitivity-inference.md` | HonestDiD, DRDID, coefficient extraction |
| `references/did-advanced-methods.md` | Non-standard treatment structures and alternative methods |
| `references/did-troubleshooting.md` | Install failures, runtime errors, numerical issues |

### Package quick starts

Use [the generated package index](references/package-index.md) for the complete
inventory and links to quick starts. It is derived from
`references/package-registry.json`; package updates do not require rewriting a
function menu. [Package maintenance](PACKAGE_MAINTENANCE.md) explains installed
help, offline checks, and the distinction between observed and validated versions.

The step guides are the workflow contracts. This file should stay a thin router.
