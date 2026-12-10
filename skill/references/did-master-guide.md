# Modern Difference-in-Differences: Conceptual Guide

## Contents
- [How to Use This Guide](#how-to-use-this-guide)
- [1. Why TWFE Fails Under Staggered Adoption](#1-why-twfe-fails-under-staggered-adoption)
- [2. The Five-Step Workflow](#2-the-five-step-workflow)
- [3. Choosing an Estimator](#3-choosing-an-estimator)
- [4. Event Studies Used for Inference](#4-event-studies-used-for-inference)
- [5. Clustering and Few Clusters](#5-clustering-and-few-clusters)
- [6. Reporting Checklist](#6-reporting-checklist)

## How to Use This Guide

This guide explains the ideas behind the five-step workflow of Roth,
Sant'Anna, Bilinski and Poe (2023). It has no R code. Each step guide holds
the tested recipes, so follow the links for code:

| Step | Guide |
|---|---|
| 1. Treatment structure | [did-step-1-treatment-structure.md](did-step-1-treatment-structure.md) |
| 2. TWFE diagnostics | [did-step-2-diagnostics.md](did-step-2-diagnostics.md) |
| 3. Robust estimation | [did-step-3-estimation.md](did-step-3-estimation.md) |
| 4. Pre-trend power | [did-step-4-power-analysis.md](did-step-4-power-analysis.md) |
| 5. Sensitivity analysis | [did-step-5-sensitivity-inference.md](did-step-5-sensitivity-inference.md) |
| Errors and fixes | [did-troubleshooting.md](did-troubleshooting.md) |

## 1. Why TWFE Fails Under Staggered Adoption

The canonical design compares outcome changes of a treated and an untreated
group across two periods. It identifies the average treatment effect on the
treated (ATT) under **parallel trends**: without treatment, both groups would
have followed the same path. Two-way fixed effects (TWFE) regression,
`Y_it = alpha_i + lambda_t + beta * D_it + e_it`, reproduces that comparison
when everyone is treated at the same date.

With staggered adoption and effects that vary across cohorts or over time,
`beta` is no longer an average of treatment effects:

- **Goodman-Bacon (2021):** `beta` is a weighted average of all 2x2
  comparisons. Treated vs. never-treated units and earlier- vs. later-treated
  units (before the later group is treated) are clean comparisons. Two types
  use already-treated units as controls and are **forbidden**: "Later vs
  Earlier Treated" and "Later vs Always Treated". When effects grow over
  time, these comparisons subtract part of the effect.
- **de Chaisemartin and D'Haultfoeuille (2020):** `beta` is a weighted sum of
  group-time effects whose weights sum to one, and some weights can be
  negative. The `sigma_fe` measure is the smallest standard deviation of the
  cell-level effects that is compatible with `beta` and an ATT of zero; a
  small value means modest heterogeneity could flip the sign.

Step 2 measures both problems. Its
[severity table](did-step-2-diagnostics.md#severity-thresholds) is the only
place where the thresholds are defined.

## 2. The Five-Step Workflow

1. **Treatment structure.** Classify the design: one adoption date or
   staggered, absorbing or reversible, binary or continuous. Confirm that a
   comparison group exists (never-treated or not-yet-treated units). Drop
   always-treated units (first treated at or before the first period) before
   every estimator; never recode them as never-treated. Code
   never-treated units the way each estimator expects. See
   [never-treated coding](did-step-1-treatment-structure.md#never-treated-coding-conversion).
2. **Diagnose TWFE.** Report the Bacon forbidden-comparison weight and the
   TwoWayFEWeights negative-weight measures. They motivate the switch to
   robust estimators; robust estimators are recommended even when the
   diagnostics are mild.
3. **Estimate with robust estimators.** Run a primary estimator and at least
   one alternative, compare them on matched estimands, and cluster at the
   level of treatment assignment.
4. **Assess pre-trends with power in mind.** A non-significant pre-test is
   informative only if it would have detected violations that matter.
   `pretrends` reports the linear trend the pre-test detects with 50% or 80%
   power, and what that trend would do to the post-period estimate.
5. **Sensitivity analysis.** HonestDiD gives confidence intervals that stay
   valid when parallel trends fails by a bounded amount, and the breakdown
   value says how large the violation must be before the effect is no longer
   significant.

Steps 2 to 5 apply to staggered binary absorbing designs. Reversible,
non-binary or continuous treatments go to
[did-advanced-methods.md](did-advanced-methods.md).

## 3. Choosing an Estimator

| Package | Estimator | Comparison units (default) | Never-treated code | Overall ATT |
|---|---|---|---|---|
| `did` | Callaway-Sant'Anna (CS) | Never-treated (`"notyettreated"` is an option) | `0` | `aggte(type = "simple")` |
| `fixest` | Sun-Abraham (SA) via `sunab()` | Never-treated | `Inf` | `aggregate(model, agg = "ATT")` |
| `didimputation` | Borusyak-Jaravel-Spiess (BJS) | All untreated observations | `0` | Static call (no `horizon`) |
| `did2s` | Gardner two-stage | All untreated observations | treat = 0 | Static `i(treat)` second stage |
| `staggered` | Roth-Sant'Anna | Not-yet-treated cohorts | `Inf` | `estimand = "simple"` |

Points that change results:

- **CS** is transparent and supports covariates (doubly robust). It drops
  every unit with a missing period unless `allow_unbalanced_panel = TRUE`,
  which switches to repeated cross-section estimators and can be much
  noisier.
- **SA** is fast; `coef()` reports event-time effects while `vcov()` is the
  larger cohort-by-period matrix, so use `HonestDiD:::sunab_beta_vcv()` for
  matched inputs.
- **BJS and Gardner** impute untreated outcomes from all untreated
  observations, which assumes parallel trends in every pre-period. Neither
  needs a balanced panel. `did2s()` must run with
  `fixest::setFixest_estimation(fixef.rm = "none")`, or fixest drops units
  with a single untreated period (on `mpdta`, the whole 2004 cohort).
- **staggered** is efficient only if treatment timing is as good as random,
  a stronger assumption than parallel trends. It needs `Inf` for
  never-treated units: with `0` it silently returns wrong estimates.
- **Compare like with like.** On `mpdta`, CS with never-treated controls and
  the SA aggregate both give -0.0400; BJS and Gardner static ATTs both give
  -0.0477. An unweighted mean of event-time coefficients is a different
  estimand and should not be compared with these.
- **Covariates.** CS takes `xformla`. In SA, BJS and Gardner a time-invariant
  covariate next to unit fixed effects is dropped or causes an error;
  interact it with time (`i(year, x)`).

Details and code: [Step 3](did-step-3-estimation.md).

## 4. Event Studies Used for Inference

Steps 4 and 5 need event-study coefficients, their full covariance matrix and
the event times:

- **Reference period.** Use `base_period = "universal"` in CS so every
  coefficient is measured against one omitted period: `e = -1`, or
  `-1 - anticipation`. The default `"varying"` base makes pre-period
  estimates period-to-period changes, and the MCP refuses such event studies
  in Steps 4 and 5.
- **Covariance.** CS returns no covariance matrix; build it from the influence
  function (`crossprod(IF) / n^2`; when clustering above the unit, sum the
  influence function within clusters and divide by n², as `did` 2.5.0 and later
  do; older `did` averages it within clusters and divides by G²). The diagonal
  `diag(se^2)` ignores correlations of about 0.5 to 0.7 on `mpdta` and made the
  post-average CI 32% too narrow. SA and did2s
  have full matrices; BJS and staggered report standard errors only, so their
  diagonal covariance must be flagged.
- **Which event study.** Use CS or SA in Steps 4 and 5. The pre-period
  coefficients of did2s (its first stage uses those observations) and
  staggered (random timing) are not comparable placebo estimates.
- **Power.** `pretrends::slope_for_power()` gives the slope of a linear trend,
  `slope * (t - referencePeriod)`, that is detected with a given power. The
  power is that of rejecting when any pre-period coefficient has |t| > 1.96,
  not of a joint F-test.
- **Target.** HonestDiD analyzes one linear combination of post-period
  effects. Its default is the first post-period effect; this skill uses the
  average of the effects at `e >= 0` (anticipation periods get weight 0) and
  always states the target.
- **Breakdown value.** The largest M-bar whose robust confidence interval
  still excludes zero. It is 0 when the original interval already covers
  zero, and "at least" the largest tested value when every tested value
  excludes zero.

Recipes: [Step 4](did-step-4-power-analysis.md) and
[Step 5](did-step-5-sensitivity-inference.md).

## 5. Clustering and Few Clusters

Cluster at the level at which treatment is assigned: randomness comes from
which units are treated, so units that share an assignment share a shock.
Per-estimator syntax and the reliability bands for the number of treated
clusters are in the
[clustering table](did-step-3-estimation.md#clustering-standard-errors).

With few treated clusters, cluster-robust standard errors are too small.
Options are aggregating to the assignment level, randomization inference
(requires exchangeable assignment) or a wild cluster bootstrap (requires
homogeneity assumptions). A pragmatic alternative treats common shocks to
the treated clusters as a violation of parallel trends and bounds it with
HonestDiD, which turns the inference problem into a sensitivity analysis.

## 6. Reporting Checklist

- Treatment structure, cohort sizes, never-treated count, dropped units and
  how never-treated units were coded.
- Bacon forbidden weight and the TwoWayFEWeights measures with their
  severity bands.
- The primary estimator, its comparison group, base period and clustering
  level; at least one alternative estimator on a matched estimand.
- An event-study plot whose bands are labeled pointwise or simultaneous.
- Detectable slopes at 50% and 80% power, with their implied post-period bias
  relative to the estimate.
- The HonestDiD target, restriction (relative magnitudes or smoothness),
  robust intervals and breakdown value.
- Windows or pre-periods chosen before seeing results; when a robustness
  window is shown, report the full-window result too.
