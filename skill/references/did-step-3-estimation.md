# Step 3: Choose and Run Robust Estimators (5 Core Methods)

## Contents
- [Tool-Aware Path](#tool-aware-path)
- [Estimator Comparison Table](#estimator-comparison-table)
- [Before Any Estimator: Drop Always-Treated Units](#before-any-estimator-drop-always-treated-units)
- [1. Callaway & Sant'Anna (did)](#1-callaway--santanna-did)
- [2. Sun & Abraham (fixest)](#2-sun--abraham-fixest)
- [3. Borusyak-Jaravel-Spiess / BJS (didimputation)](#3-borusyak-jaravel-spiess--bjs-didimputation)
- [4. Gardner Two-Stage (did2s)](#4-gardner-two-stage-did2s)
- [5. Roth & Sant'Anna (staggered)](#5-roth--santanna-staggered)
- [Restricting Event Study Windows](#restricting-event-study-windows)
- [Compositional Effects in CS Dynamic Aggregation](#compositional-effects-in-cs-dynamic-aggregation)
- [Multi-Estimator Comparison Template](#multi-estimator-comparison-template)
  - [Interpreting Multi-Estimator Comparison](#interpreting-multi-estimator-comparison)
  - [Diagnosing SA Ran But Is Biased](#diagnosing-sa-ran-but-is-biased)
  - [Estimator Failure / Fallback Decision Tree](#estimator-failure--fallback-decision-tree)
- [Robustness Grid](#robustness-grid)
- [Common Pitfalls](#common-pitfalls)
- [Clustering Standard Errors](#clustering-standard-errors)
  - [Clustering at the Assignment Level](#clustering-at-the-assignment-level)
  - [Few-Cluster Problem](#few-cluster-problem)
  - [Event-Time Composition](#event-time-composition)
  - [What Agreement Between Estimators Shows](#what-agreement-between-estimators-shows)
- [Iterative Parallel Trends Workflow](#iterative-parallel-trends-workflow)
  - [Step A: Assess Selection Mechanisms](#step-a-assess-selection-mechanisms)
  - [Step B: Estimate Without Covariates First](#step-b-estimate-without-covariates-first)
  - [Step C: Check Covariate Overlap](#step-c-check-covariate-overlap)
  - [Step D: Re-Estimate with Covariates](#step-d-re-estimate-with-covariates)
  - [Covariate Syntax Across Estimators](#covariate-syntax-across-estimators)
  - [Step E: Pre-Test of Conditional Parallel Trends](#step-e-pre-test-of-conditional-parallel-trends)

This file covers the five core heterogeneity-robust estimators for staggered DiD with binary, absorbing treatment. Treat this file as the authoritative Step 3 workflow contract; `SKILL.md` should only route here. For non-binary, reversible, or continuous treatments, see `did-advanced-methods.md`.

All examples use `did::mpdta` (500 counties, 2003-2007, cohorts 2004, 2006 and 2007, 309 never-treated counties). `mpdta$treat` is an ever-treated flag, so the examples build the currently-treated indicator `D` themselves.

## Tool-Aware Path

When `did-mcp` is registered, run estimators via the Step 3 tools instead of writing the per-package R by hand. `did_estimate` and `did_compare_estimators` convert the never-treated coding for each estimator and return a standardized `{overall, event_study, metadata, handle}` envelope.

| Goal | Tool | Notes |
|---|---|---|
| Run one of five estimators | `did_estimate` with `estimator` ∈ {`cs`, `sa`, `bjs`, `did2s`, `staggered`} | `cs` → `did::att_gt` + `aggte` (`base_period = "universal"` by default; optional `seed`), `sa` → `fixest::feols` + `sunab`, `bjs` → `didimputation::did_imputation` (no balance requirement), `did2s` → `did2s::did2s` (all fixed effects kept), `staggered` → `staggered::staggered`. The overall ATT for `bjs` and `did2s` is each package's static ATT. |
| Run several and compare | `did_compare_estimators` with an `estimators` array | Per-estimator envelopes plus a wide table keyed on `event_time`. |
| See how much the estimate depends on each choice | `did_robustness` on the main specification | One row per changed choice: the other estimators; cs `control_group`, `anticipation` and `est_method`; without covariates; unit vs assignment-level clusters; and, when `vary` includes `drop_cohort`, the sample without each treated cohort. Returns `rows`, `summary` and `notes`; creates no handle. See [Robustness Grid](#robustness-grid). |
| Pull a canonical event study | `did_extract_event_study` on any `estimate_N` handle | Returns `{betahat, sigma, tVec, sigma_is_diagonal_fallback, fallback_reason, vcov_source, reference_period}`. CS uses the influence-function covariance (see [Clustering](#clustering-standard-errors)), SA uses `HonestDiD:::sunab_beta_vcv`, did2s its full `vcov()`. BJS and staggered report standard errors only, so their `sigma` is diagonal and flagged. `reference_period` is the omitted event time: -1, or -1 - anticipation for CS. The pre-period coefficients of did2s and staggered are not comparable placebo estimates and the tools warn about it: use `cs` or `sa` for Steps 4-5. |

**Always-treated units** (first treated at or before the first sample period) are dropped before every estimator, as `did` does; the count is `metadata.n_always_treated_dropped`, with the warning "Dropped N always-treated unit(s) ...". **SA without never-treated units** uses the last-treated cohort G as the control and drops periods >= G; the metadata then has `control_group = "last_treated_cohort"` and `control_cutoff_period = G`.

**Covariates**: pass `xformla_vars: string[]` (e.g. `["lpop"]`). `cs` uses `xformla`; `sa`, `bjs` and `did2s` interact time-invariant covariates with time; `staggered` rejects covariates. **Clustering**: pass `cluster_var`; defaults to the panel's id_var. When `did_profile_design` returns an `assignment_note`, pass its column as `cluster_var` to every estimator ([Clustering at the Assignment Level](#clustering-at-the-assignment-level)). Each estimate's metadata then carries `clusters` (`var`, `n_clusters`, `n_treated_clusters`, `n_never_treated_clusters`, `treated_clusters_by_cohort`, `applied`, `few_threshold`) and `event_composition` (cohorts, treated units and treated clusters at each event time), plus reliability notes; `staggered` cannot cluster and says so. SA's comparison group is reported as `nevertreated` when never-treated units exist. **Event window**: `min_e` / `max_e` restrict the event-study output.

**Covariate-aware single-period DiD**: for a two-period design with covariates, use `did_drdid` (wraps `DRDID::drdid`); see Step 5.

The R recipes below are the **code-gen fallback** when the MCP is not registered.

## Estimator Comparison Table

| Package | Function | Approach | Comparison units (default) | Never-treated code | Unbalanced panel | Overall ATT |
|---------|----------|----------|----------------------------|--------------------|------------------|-------------|
| `did` | `att_gt()` + `aggte()` | Callaway-Sant'Anna | Never-treated (`"notyettreated"` optional) | `0` (`Inf` also works; never `NA`) | Drops units with gaps unless `allow_unbalanced_panel = TRUE` | `aggte(type = "simple")` |
| `fixest` | `feols()` + `sunab()` | Sun-Abraham | Never-treated; last-treated cohort if none | `Inf` (`NA` drops rows) | Uses available rows | `aggregate(model, agg = "ATT")` |
| `didimputation` | `did_imputation()` | Borusyak-Jaravel-Spiess | All untreated observations | `0` (`NA`, `Inf` also work) | Uses available rows | Static call (no `horizon`) |
| `did2s` | `did2s()` | Gardner two-stage | All untreated observations | 0/1 treatment indicator | Uses available rows | Static second stage `i(D, ref = 0)` |
| `staggered` | `staggered()` | Roth-Sant'Anna | Not-yet-treated cohorts; assumes random timing | `Inf` (`0` is read as a cohort) | Drops units with gaps | `estimand = "simple"` |

On `mpdta` without covariates: CS (never-treated) and the SA aggregate are both -0.0400; BJS and Gardner static ATTs are both -0.0477; `staggered` gives -0.0471. CS/SA weight cohorts by size over post-periods; BJS/Gardner weight every treated observation equally. These are different estimands, so small gaps are expected.

## Before Any Estimator: Drop Always-Treated Units

Units first treated at or before the first sample period have no untreated outcome, so no estimator can use them as treated units, and they must not serve as controls (Step 1, Check 5). `did::att_gt()` drops them itself ("Dropped 5 units that were already treated in the first period."). Drop them once, before every estimator, so that all estimators use the same sample, as the MCP does:

```r
drop_always_treated <- function(df, idname, tname, gname) {
  g <- df[[gname]]
  never <- is.na(g) | g == 0 | is.infinite(g)
  always <- !never & g <= min(df[[tname]], na.rm = TRUE)
  ids <- unique(df[[idname]][always])
  if (length(ids) > 0) {
    warning(sprintf(
      "Dropped %d always-treated unit(s) (first treated at or before the first period, so no untreated outcome is observed).",
      length(ids)), call. = FALSE)
  }
  df[!df[[idname]] %in% ids, , drop = FALSE]
}

library(did)
data(mpdta)
mpdta <- drop_always_treated(mpdta, "countyreal", "year", "first.treat")   # none in mpdta
```

Report the number of dropped units.

---

## 1. Callaway & Sant'Anna (`did`)

### Installation
```r
install.packages("did")
```

### Key Functions

**`att_gt(yname, tname, idname, gname, data, ...)`** -- Group-time ATTs

Key parameters (defaults in `did` 2.3.0):
- `control_group`: `"nevertreated"` (default) or `"notyettreated"` (adds not-yet-treated units). Without never-treated units, `did` uses the last-treated cohort as the comparison group under either choice and drops the periods from its adoption on; the MCP then reports `control_group = "last_treated_cohort"` for `"nevertreated"`.
- `base_period`: `"varying"` (default) or `"universal"`. Use `"universal"` for any event study passed to Steps 4-5: every coefficient is then relative to `e = -1`, which is normalized to 0. With `"varying"`, pre-period estimates are period-to-period changes. The overall ATT is the same under both.
- `est_method`: `"dr"` (doubly robust, default), `"ipw"`, or `"reg"`.
- `xformla`: covariate formula (e.g., `~ lpop`).
- `anticipation`: periods of anticipation (default 0).
- `bstrap = TRUE`, `cband = TRUE`: multiplier bootstrap with simultaneous bands. Call `set.seed()` first; results vary slightly between runs.
- `clustervars`: one column name (e.g., `"state"`). A vector of two names errors. `did` 2.5.0 and later cluster with or without the bootstrap (`bstrap = FALSE` gives analytical cluster-robust standard errors). Earlier versions cluster only with `bstrap = TRUE`; with `bstrap = FALSE` their standard errors ignore it (with a warning).
- `allow_unbalanced_panel`: `FALSE` (default) drops every unit with a missing period ("Converting to balanced panel by dropping them"). `TRUE` keeps them but switches to the repeated cross-section estimators (no within-unit differencing), which can be much noisier: with 5% of `mpdta` rows removed at random, the overall ATT is -0.046 (SE 0.015) after dropping the 111 incomplete units and 0.033 (SE 0.044) with `TRUE`. Compare with BJS or Gardner, which use the available observations of every unit.
- `weightsname`: a column name; weights must be constant within unit.

**`aggte(MP, type, ...)`** -- Aggregate treatment effects
- `type`: `"simple"` (overall ATT), `"dynamic"` (event study), `"group"`, `"calendar"`
- `balance_e`: a number of post-treatment periods (≥ 0). Keeps only cohorts observed for event times 0 to `balance_e`. Negative values error.
- `min_e`, `max_e`: restrict the event-time window.

**`ggdid(object)`** -- Event study plot

### Data Preparation
```r
# CS needs a numeric (double) cohort column with 0 for never-treated.
# NA rows are dropped as missing, and an integer column loses never-treated units.
df$first_treat[is.na(df$first_treat)] <- 0
df$first_treat <- as.numeric(df$first_treat)
```

### Complete Example
```r
library(did)

data(mpdta)

set.seed(20260101)   # the multiplier bootstrap is random
cs_out <- att_gt(
  yname = "lemp", tname = "year", idname = "countyreal",
  gname = "first.treat", data = mpdta,
  control_group = "nevertreated",   # the default
  base_period = "universal",        # needed for Steps 4-5
  est_method = "dr", xformla = ~ lpop,
  clustervars = "countyreal")

summary(cs_out)   # includes the Wald pre-test p-value (cs_out$Wpval)

# Event study. With bstrap = TRUE and cband = TRUE the bands are
# simultaneous: critical value cs_es$crit.val.egt instead of 1.96.
cs_es <- aggte(cs_out, type = "dynamic")
summary(cs_es)
ggdid(cs_es, title = "Event Study: Callaway & Sant'Anna")

cs_overall <- aggte(cs_out, type = "simple")   # -0.0418 with lpop
summary(cs_overall)

cs_group <- aggte(cs_out, type = "group")
summary(cs_group)
```

Label event-study bands as simultaneous (`cband = TRUE`) or pointwise (`cband = FALSE`) when you report them.

### With Sampling Weights

```r
# `weightsname` takes a column name (constant within unit)
mpdta$pop_weight <- exp(mpdta$lpop)
cs_wt <- att_gt(yname = "lemp", tname = "year", idname = "countyreal",
                gname = "first.treat", data = mpdta,
                weightsname = "pop_weight",
                bstrap = FALSE, cband = FALSE)
aggte(cs_wt, type = "simple")   # -0.0184 (SE 0.0137)
```

---

## 2. Sun & Abraham (`fixest`)

### Installation
```r
install.packages("fixest")
```

`sunab()` is not an exported function (`fixest::sunab` errors); it is recognized inside `feols()` formulas, with or without `library(fixest)`.

### Key Functions

**`feols(fml, data, ...)`** with `sunab(cohort, period, ref.p = -1, bin.rel, ...)` -- interaction-weighted event study
- Never-treated units need a cohort value outside the observed periods; use `Inf`. `NA` drops the rows (on `mpdta` 1,545 of 2,500), and `0` only works when 0 is not a period.
- Fixed effects after `|` (e.g., `| unit + time`); `cluster = ~unit`.
- `coef()` returns event-time effects while `vcov()` is the larger cohort-by-period matrix. Use `aggregate(model, agg = "ATT")` for the overall ATT and `HonestDiD:::sunab_beta_vcv(model)` for matched coefficients and covariance.

**`iplot(model, ...)`** -- Event study plot; **`etable(...)`** -- regression tables

### Data Preparation
```r
# Never-treated must be Inf (NA rows are dropped)
df$first_treat[is.na(df$first_treat) | df$first_treat == 0] <- Inf
```

### Complete Example
```r
library(fixest)
library(did)   # mpdta

data(mpdta)
mpdta$g_sa <- ifelse(mpdta$first.treat == 0, Inf, mpdta$first.treat)

sa_out <- feols(lemp ~ sunab(g_sa, year) | countyreal + year,
                data = mpdta, cluster = ~countyreal)
summary(sa_out)

iplot(sa_out, main = "Event Study: Sun & Abraham",
      xlab = "Periods Relative to Treatment", ylab = "Treatment Effect")

# Overall ATT (cohort-size weighted); equals CS with never-treated controls
aggregate(sa_out, agg = "ATT")   # -0.0400 (SE 0.0118)

# Matched event-time coefficients and covariance for Steps 4-5
bv    <- HonestDiD:::sunab_beta_vcv(sa_out)
beta  <- as.numeric(bv$beta)
sigma <- bv$sigma
tVec  <- bv$cohorts   # -4 -3 -2 0 1 2 3 (e = -1 is the reference)
```

> **Weights**: `feols(..., weights = ~W)` uses formula syntax (not a string).

### No Never-Treated Units

Without never-treated units, use the last-treated cohort G as the control group and drop the periods from G on, when it is treated (Sun & Abraham 2021). This needs at least two cohorts. The MCP does the same and records `control_group = "last_treated_cohort"` and `control_cutoff_period = G`.

```r
sa_last_cohort_control <- function(df, gname, tname) {
  cohorts <- sort(unique(df[[gname]][is.finite(df[[gname]])]))
  if (length(cohorts) < 2) {
    stop("SA without never-treated units needs at least two cohorts: the last-treated cohort is the control.",
         call. = FALSE)
  }
  G <- max(cohorts)
  out <- df[df[[tname]] < G, , drop = FALSE]
  out[[gname]][out[[gname]] == G] <- Inf
  message(sprintf(
    "SA: no never-treated units; the last-treated cohort (%s) is the control group and periods >= %s were dropped (Sun & Abraham 2021).",
    G, G))
  out
}

# mpdta without its never-treated counties: 2007 is the control cohort,
# and only 2003-2006 are kept
treated_only <- mpdta[mpdta$first.treat > 0, ]
sa_data <- sa_last_cohort_control(treated_only, "first.treat", "year")
sa_nt <- feols(lemp ~ sunab(first.treat, year) | countyreal + year,
               data = sa_data, cluster = ~countyreal)
aggregate(sa_nt, agg = "ATT")   # -0.0440 (SE 0.0193); event times -3 to 2
```

### Warning: Small or Singleton Cohorts

SA estimates one coefficient per cohort and relative period, so a cohort with very few units makes those coefficients noisy. Symptoms: a non-PSD VCOV message, standard errors of 0, very large standard errors, collinearity drops.

```r
# Cohort sizes (one row per unit)
units <- mpdta[!duplicated(mpdta$countyreal), ]
cohort_sizes <- table(units$g_sa[is.finite(units$g_sa)])
print(cohort_sizes)   # 2004: 20, 2006: 40, 2007: 131
small <- names(cohort_sizes)[cohort_sizes < 5]
if (length(small) > 0) {
  warning(sprintf(
    "Cohorts with < 5 units: %s. Consider dropping them (report it), binning distant event times with sunab(..., bin.rel = ...), or using CS.",
    paste(small, collapse = ", ")))
}
```

Do not merge a small cohort into a neighbouring one: that assigns the wrong adoption date to its units.

Collinearity drops are also expected when there are no never-treated units and the last-treated cohort is left in the data after it is treated; use [No Never-Treated Units](#no-never-treated-units) instead. They do not depend on a ratio of periods to cohorts; `mpdta` (5 periods, 3 cohorts) runs without any.

### Warning: Non-Positive-Semi-Definite VCOV

If fixest reports that the VCOV matrix is not positive semi-definite, it has replaced negative eigenvalues with zero. Downstream HonestDiD and pretrends results then rest on a modified matrix.

**Response strategies:**
1. **Diagnose the cause**: usually tiny cohorts or long leads/lags that only one cohort reaches.
2. **Drop tiny cohorts** and report it.
3. **Bin distant event times in estimation**, not just in the plot (`iplot(xlim = )` only changes the figure). `bin.rel` must name relative periods that exist and must be written literally in the formula:
   ```r
   sa_bin <- feols(lemp ~ sunab(g_sa, year, bin.rel = list("-3" = c(-4, -3))) |
                     countyreal + year, data = mpdta, cluster = ~countyreal)
   aggregate(sa_bin, agg = "ATT")   # -0.0415: binning restricts the model
   ```
   Binning assumes equal effects within the bin and changes the other estimates, so report it.
4. **Switch estimator**: CS estimates each group-time effect separately and is less affected.

Keep cluster-robust standard errors. Heteroskedasticity-robust standard errors make the warning go away but ignore within-unit correlation. In a placebo simulation (300 units, 10 periods, AR(1) errors with ρ = 0.8, no true effect) they rejected the null for the SA aggregate ATT in 9.8% of 500 replications at the 5% level, against 4.8% for clustered errors.

> See `references/did-troubleshooting.md` for the full troubleshooting entry.

### Multiple Outcomes
```r
mpdta$emp <- exp(mpdta$lemp)
multi <- feols(c(lemp, emp) ~ sunab(g_sa, year) | countyreal + year,
               data = mpdta, cluster = ~countyreal)
etable(multi, agg = "ATT")   # one ATT row per outcome
```

---

## 3. Borusyak-Jaravel-Spiess / BJS (`didimputation`)

### Installation
```r
install.packages("didimputation")
```

### Key Function

**`did_imputation(data, yname, gname, tname, idname, first_stage = NULL, wname = NULL, horizon = NULL, pretrends = NULL, cluster_var = NULL)`**
- Without `horizon`: one static ATT that weights every treated observation equally. Use this as the overall ATT; do not average the event-study coefficients.
- `horizon = TRUE`: event-study effects.
- `pretrends`: leads to test, e.g. `TRUE` or `-3:-1`. The leads are estimated relative to the untreated periods that are not listed, so the estimates change with the set requested. Listing a lead that does not exist errors ("Pretrends not found in event_time").
- Returns a data.table with `term`, `estimate`, `std.error`, `conf.low`, `conf.high`.

### Data Preparation

- Accepts a data.frame or data.table; no balanced panel needed.
- Never-treated: `0` (`NA` and `Inf` give the same result). A finite future sentinel (e.g. 9999) is read as a real cohort and can create artificial event times; recode it with `recode_never_treated()` from Step 1.
- `gname` and `yname` numeric.

### Complete Example
```r
library(didimputation)
library(did)   # mpdta

data(mpdta)

# Static ATT
bjs_static <- did_imputation(
  data = mpdta, yname = "lemp", gname = "first.treat",
  tname = "year", idname = "countyreal")
print(bjs_static)   # treat: -0.0477 (SE 0.0132)

# Event study with pre-trend leads
bjs_es <- did_imputation(
  data = mpdta, yname = "lemp", gname = "first.treat",
  tname = "year", idname = "countyreal",
  horizon = TRUE, pretrends = TRUE)
print(bjs_es)   # terms -4, -3, -2, 0, 1, 2, 3
```

### With Sampling Weights

```r
mpdta$pop_weight <- exp(mpdta$lpop)
bjs_wt <- did_imputation(
  data = mpdta, yname = "lemp", gname = "first.treat",
  tname = "year", idname = "countyreal",
  wname = "pop_weight")
```

---

## 4. Gardner Two-Stage (`did2s`)

### Installation
```r
install.packages("did2s")
```

### Key Function

**`did2s(data, yname, first_stage, second_stage, treatment, cluster_var, weights = NULL, bootstrap = FALSE, n_bootstraps = 250, verbose = TRUE)`**
- `first_stage`: fixed effects and covariates estimated on untreated observations (e.g., `~ 0 | unit + time`).
- `second_stage`: the treatment terms. `~ i(D, ref = 0)` gives the static ATT; `~ i(rel_time, ref = c(-1, Inf))` gives the event study.
- `treatment`: name of the 0/1 currently-treated indicator.

### Keep Every Fixed Effect

`did2s()` has no `fixef.rm` argument and its first stage uses fixest's default, which removes fixed effects estimated from a single observation. A unit with one untreated period then disappears: on `mpdta` the whole 2004 cohort is dropped (2,400 rows, ATT -0.0337 instead of -0.0477). Run `did2s()` with `fixef.rm = "none"` and restore the setting afterwards:

```r
did2s_keep_all <- function(...) {
  previous <- fixest::getFixest_estimation()$fixef.rm
  fixest::setFixest_estimation(fixef.rm = "none")
  on.exit(fixest::setFixest_estimation(
    fixef.rm = if (is.null(previous)) "perfect_fit" else previous), add = TRUE)
  did2s::did2s(...)
}
```

### Complete Example
```r
library(did2s)
library(fixest)
library(did)   # mpdta

data(mpdta)
mpdta$D <- as.integer(mpdta$first.treat > 0 & mpdta$year >= mpdta$first.treat)

# Static ATT
gardner_static <- did2s_keep_all(
  data = mpdta, yname = "lemp",
  first_stage = ~ 0 | countyreal + year,
  second_stage = ~ i(D, ref = 0),
  treatment = "D", cluster_var = "countyreal", verbose = FALSE)
summary(gardner_static)   # D::1: -0.0477 (SE 0.0135), 2,500 observations

# Event study
mpdta$rel_time <- ifelse(mpdta$first.treat > 0,
                         mpdta$year - mpdta$first.treat, Inf)
gardner_es <- did2s_keep_all(
  data = mpdta, yname = "lemp",
  first_stage = ~ 0 | countyreal + year,
  second_stage = ~ i(rel_time, ref = c(-1, Inf)),
  treatment = "D", cluster_var = "countyreal", verbose = FALSE)

iplot(gardner_es, main = "Event Study: Gardner (did2s)",
      xlab = "Periods Relative to Treatment", ylab = "Treatment Effect")
```

**Pre-period coefficients are not placebo estimates.** The pre-treatment observations of the treated units are in the first stage, so their second-stage residuals are mechanically small; the pre-period coefficients are not comparable to CS or SA placebo estimates. Use a CS or SA event study for the pre-trend power analysis and HonestDiD (Steps 4-5). The MCP warns about this.

### With Controls and Weights
```r
# Time-invariant covariates must be interacted with time; on their own they
# are absorbed by the unit fixed effects and did2s() errors.
gardner_ctrl <- did2s_keep_all(
  data = mpdta, yname = "lemp",
  first_stage = ~ i(year, lpop, ref = 2003) | countyreal + year,
  second_stage = ~ i(D, ref = 0),
  treatment = "D", cluster_var = "countyreal", verbose = FALSE)   # -0.0506

# Sampling weights: a column name
mpdta$pop_weight <- exp(mpdta$lpop)
gardner_wt <- did2s_keep_all(
  data = mpdta, yname = "lemp",
  first_stage = ~ 0 | countyreal + year,
  second_stage = ~ i(D, ref = 0),
  treatment = "D", cluster_var = "countyreal",
  weights = "pop_weight", verbose = FALSE)
```

---

## 5. Roth & Sant'Anna (`staggered`)

### Installation
```r
install.packages("staggered")
```

### Key Function

**`staggered(df, i, t, g, y, estimand, eventTime = 0, ...)`**
- `g`: first treatment period; `Inf` for never-treated. With `0`, never-treated units are read as a cohort treated in period 0 and the estimate is wrong without any error (-0.370 instead of -0.047 on `mpdta`).
- `estimand`: `"simple"`, `"cohort"`, `"calendar"`, or `"eventstudy"`; `eventTime` sets the event times (negative values give placebo leads).
- Efficient under **random treatment timing**: adoption dates must be as good as randomly assigned, which is stronger than parallel trends. Use it when the timing is plausibly random (e.g., a staggered rollout by lottery), and compare with CS otherwise.
- `staggered_cs()` and `staggered_sa()` return the CS (not-yet-treated) and SA estimators with design-based standard errors.
- No covariates, no clustering argument, no weights. Units with missing periods are dropped with a warning.
- Pre-period (`eventTime < 0`) estimates are not comparable placebo estimates: they are efficient-weighted contrasts under random timing, not the CS or SA comparisons against the period before treatment. Use a CS or SA event study for Steps 4-5; the MCP warns about this.

### Data Preparation
```r
# staggered requires Inf for never-treated (not 0 or NA)
df$first_treat[is.na(df$first_treat) | df$first_treat == 0] <- Inf
```

### Complete Example
```r
library(staggered)
library(ggplot2)
library(did)   # mpdta

data(mpdta)
mpdta$g_inf <- ifelse(mpdta$first.treat == 0, Inf, mpdta$first.treat)

stag_simple <- staggered(df = mpdta, i = "countyreal", t = "year",
                         g = "g_inf", y = "lemp", estimand = "simple")
print(stag_simple)   # -0.0471 (SE 0.0116)

# Event study with placebo leads
stag_es <- staggered(df = mpdta, i = "countyreal", t = "year",
                     g = "g_inf", y = "lemp",
                     estimand = "eventstudy", eventTime = -3:3)

ggplot(stag_es, aes(x = eventTime, y = estimate)) +
  geom_pointrange(aes(ymin = estimate - 1.96 * se,
                      ymax = estimate + 1.96 * se)) +
  geom_hline(yintercept = 0, linetype = "dashed") +
  labs(title = "Event Study: Staggered (Roth & Sant'Anna)",
       x = "Periods Since Treatment", y = "Effect") +
  theme_minimal()

# Other estimands
for (est in c("simple", "cohort", "calendar")) {
  result <- staggered(df = mpdta, i = "countyreal", t = "year",
                      g = "g_inf", y = "lemp", estimand = est)
  cat(sprintf("%s: estimate = %.4f (SE = %.4f)\n",
              est, result$estimate, result$se))
}

# CS and SA estimators with design-based standard errors
staggered_cs(df = mpdta, i = "countyreal", t = "year",
             g = "g_inf", y = "lemp", estimand = "simple")   # -0.0398
```

The package's own example data is `staggered::pj_officer_level_balanced`.

## Restricting Event Study Windows

With early adopters or long panels, event studies can span many periods whose extreme leads and lags rest on one or two cohorts. Choose the window before looking at the estimates (for example, the event times reached by most cohorts), and report the full-window results as well.

**SA (fixest):** `iplot(sa_out, xlim = c(-10, 15))` only trims the plot. To change the estimates, bin distant periods with `sunab(..., bin.rel = )` (see the non-PSD section above).

**CS (did):** `min_e` / `max_e` in `aggte()`:
```r
cs_es_win <- aggte(cs_out, type = "dynamic", min_e = -3, max_e = 2)
ggdid(cs_es_win)
```

**Gardner (did2s):** set out-of-window relative times of treated units to `NA`, which drops those rows from the second stage. Do not set them to `Inf`: that pools treated observations into the reference group and biases every coefficient.
```r
mpdta$D <- as.integer(mpdta$first.treat > 0 & mpdta$year >= mpdta$first.treat)
mpdta$rel_win <- ifelse(mpdta$first.treat > 0,
                        mpdta$year - mpdta$first.treat, Inf)
out_of_window <- is.finite(mpdta$rel_win) &
  (mpdta$rel_win < -3 | mpdta$rel_win > 2)
mpdta$rel_win[out_of_window] <- NA
gardner_win <- did2s_keep_all(
  data = mpdta, yname = "lemp",
  first_stage = ~ 0 | countyreal + year,
  second_stage = ~ i(rel_win, ref = c(-1, Inf)),
  treatment = "D", cluster_var = "countyreal", verbose = FALSE)
```

---

## Compositional Effects in CS Dynamic Aggregation

`aggte(type = "dynamic")` averages group-time ATTs over the cohorts observed at each event time. The set of cohorts changes with event time: only late adopters reach long leads, only early adopters reach long lags. Estimates at those event times rest on few cohorts, are noisier, and can differ because different cohorts contribute.

### Diagnosing Composition

```r
diagnose_composition <- function(cs_out) {
  gt <- data.frame(group = cs_out$group, t = cs_out$t)
  gt$e <- gt$t - gt$group
  event_times <- sort(unique(gt$e))
  thin <- integer()
  cat("Event Time | # Cohorts | Cohorts Contributing\n")
  for (e in event_times) {
    cohorts <- sort(unique(gt$group[gt$e == e]))
    flag <- if (length(cohorts) <= 2) " <-- THIN" else ""
    cat(sprintf("%10d | %9d | %s%s\n", e, length(cohorts),
                paste(cohorts, collapse = ", "), flag))
    if (length(cohorts) <= 2) thin <- c(thin, e)
  }
  if (length(thin) > 0) {
    cat(sprintf("\n%d event times rest on <= 2 cohorts.\n", length(thin)))
    cat("Report how many cohorts each estimate uses; pre-tests and HonestDiD\n")
    cat("bounds that use these event times inherit their noise.\n")
  }
  invisible(list(event_times = event_times, thin = thin))
}

diagnose_composition(cs_out)
```

### Option 1: Balanced Composition with `balance_e`

`balance_e = k` keeps only cohorts observed for event times 0 to `k`, so the post-treatment estimates up to `k` use the same cohorts. Leads can still vary in composition.

```r
cs_es_bal <- aggte(cs_out, type = "dynamic", balance_e = 1)
ggdid(cs_es_bal, title = "Balanced Composition (balance_e = 1)")
```

> **Tradeoff**: on `mpdta`, `balance_e = 1` drops the 2007 cohort (one post period), which holds 131 of the 191 treated counties. Check how many cohorts remain.

### Option 2: Restrict the Window with `min_e` / `max_e`

Keep all cohorts but report only event times that most cohorts reach (see [Restricting Event Study Windows](#restricting-event-study-windows)).

### Decision Tree: Significant Pre-Trends at Long Leads

```
Pre-trends significant?
├─ Several leads, including those near treatment → PT likely violated.
│   Report it; Step 5 (HonestDiD) bounds the consequences.
├─ Only long leads → run diagnose_composition().
│   ├─ Those leads rest on 1-2 cohorts
│   │   → Report the full-window result. Show a pre-specified shorter
│   │     window as a robustness check, and say that the long-lead
│   │     estimates come from few cohorts. Do not drop leads because
│   │     they are significant.
│   └─ Composition is stable → genuine concern; report and discuss.
└─ None significant → check power (Step 4); then Step 5.
```

---

## Multi-Estimator Comparison Template

Compare overall ATTs from each package's own aggregation, with matched comparison groups. CS uses never-treated controls so that it matches SA. `did2s_keep_all()` comes from [Section 4](#4-gardner-two-stage-did2s) and `drop_always_treated()` from [Before Any Estimator](#before-any-estimator-drop-always-treated-units).

```r
prep_comparison_data <- function(df, yname, tname, idname, gname, cluster = idname) {
  g <- as.numeric(df[[gname]])
  never <- is.na(g) | g == 0 | is.infinite(g)
  data.frame(
    y = as.numeric(df[[yname]]), time = as.numeric(df[[tname]]),
    unit = as.numeric(factor(df[[idname]])),
    cl = as.numeric(factor(df[[cluster]])),
    g0 = ifelse(never, 0, g), ginf = ifelse(never, Inf, g),
    D = as.integer(!never & df[[tname]] >= g))
}

comparison_estimators <- list(
  "CS (never-treated)" = function(d) {
    cs <- did::att_gt("y", "time", "unit", "g0", data = d,
                      control_group = "nevertreated", clustervars = "cl")
    a <- did::aggte(cs, type = "simple")
    c(a$overall.att, a$overall.se)
  },
  "SA (aggregate ATT)" = function(d) {
    m <- fixest::feols(y ~ sunab(ginf, time) | unit + time, data = d,
                       cluster = ~cl)
    a <- aggregate(m, agg = "ATT")
    c(a[1, 1], a[1, 2])
  },
  "BJS (static)" = function(d) {
    r <- didimputation::did_imputation(data = d, yname = "y", gname = "g0",
                                       tname = "time", idname = "unit",
                                       cluster_var = "cl")
    c(r$estimate[1], r$std.error[1])
  },
  "Gardner (static)" = function(d) {
    m <- did2s_keep_all(data = d, yname = "y",
                        first_stage = ~ 0 | unit + time,
                        second_stage = ~ i(D, ref = 0), treatment = "D",
                        cluster_var = "cl", verbose = FALSE)
    c(unname(coef(m)[1]), unname(fixest::se(m)[1]))
  },
  "staggered (simple)" = function(d) {
    r <- staggered::staggered(df = d, i = "unit", t = "time", g = "ginf",
                              y = "y", estimand = "simple")
    c(r$estimate, r$se)
  })

run_did_comparison <- function(df, yname, tname, idname, gname,
                               cluster = idname, seed = 20260101) {
  df <- drop_always_treated(df, idname, tname, gname)
  d <- prep_comparison_data(df, yname, tname, idname, gname, cluster)
  set.seed(seed)   # CS bootstrap
  rows <- lapply(names(comparison_estimators), function(m) {
    est <- tryCatch(comparison_estimators[[m]](d), error = function(e) {
      message(m, " failed: ", conditionMessage(e))
      c(NA_real_, NA_real_)
    })
    data.frame(Method = m, ATT = est[1], SE = est[2])
  })
  do.call(rbind, rows)
}

results <- run_did_comparison(mpdta, "lemp", "year", "countyreal", "first.treat")
print(results)
# CS -0.0400, SA -0.0400, BJS -0.0477, Gardner -0.0477, staggered -0.0471
```

Pairs that estimate the same quantity should agree closely: CS (never-treated) with SA, and BJS with Gardner. Agreement shows robustness to weighting, not that parallel trends holds ([What Agreement Between Estimators Shows](#what-agreement-between-estimators-shows)). A large gap within a pair points to different samples or codings, not to heterogeneity.

### Interpreting Multi-Estimator Comparison

```r
interpret_comparison <- function(results) {
  ok <- results[is.finite(results$ATT), ]
  if (nrow(ok) < 2) {
    cat("Fewer than two estimators succeeded. Cannot compare.\n")
    return(invisible(NULL))
  }
  spread <- diff(range(ok$ATT))
  cv <- if (mean(ok$ATT) != 0) spread / abs(mean(ok$ATT)) else Inf
  spread_in_se <- spread / median(ok$SE, na.rm = TRUE)
  cat(sprintf("ATT range: [%.4f, %.4f]; spread = %.2f x |mean| = %.2f median SEs\n",
              min(ok$ATT), max(ok$ATT), cv, spread_in_se))
  if (cv < 0.2) {
    cat("Consistent across estimators (cv < 0.2).\n")
  } else if (spread_in_se < 1) {
    cat("Spread is large relative to the mean but smaller than one standard error:\n")
    cat("  the estimators are not distinguishable. Report all estimates.\n")
  } else {
    cat("Estimators disagree. Check matched pairs first (CS-NT vs SA, BJS vs Gardner),\n")
    cat("  then the estimands: CS/SA weight cohorts by size, BJS/Gardner weight\n")
    cat("  treated observations equally, staggered assumes random timing.\n")
  }
  sig <- abs(ok$ATT) / ok$SE > 1.96
  if (!any(sig, na.rm = TRUE) && length(unique(sign(ok$ATT))) > 1) {
    cat("NOTE: all estimates are insignificant and disagree in sign.\n")
    cat("  Do not interpret the sign; report confidence intervals.\n")
  }
  invisible(list(cv = cv, spread_in_se = spread_in_se))
}

interpret_comparison(results)   # mpdta: cv 0.17, consistent
```

### Diagnosing SA Ran But Is Biased

Without covariates, CS with never-treated controls and the SA aggregate estimate the same quantity and agree on a balanced panel (both -0.03995 on `mpdta`). When they differ, check the SA fit:

```r
diagnose_sa_reliability <- function(sa_model, cs_nt_att) {
  issues <- character()
  # The full cohort-by-period VCOV (larger than coef()) is checked here
  eig <- eigen(vcov(sa_model), symmetric = TRUE, only.values = TRUE)$values
  if (any(eig < -1e-10)) issues <- c(issues, "Non-PSD VCOV (negative eigenvalues)")
  n_zero <- sum(sqrt(pmax(diag(vcov(sa_model)), 0)) < 1e-10)
  if (n_zero > 0) issues <- c(issues, sprintf("%d zero SEs (collinearity)", n_zero))
  if (length(sa_model$collin.var) > 0) {
    issues <- c(issues, sprintf("%d terms dropped for collinearity",
                                length(sa_model$collin.var)))
  }
  sa_att <- aggregate(sa_model, agg = "ATT")[1, 1]
  gap <- abs(sa_att - cs_nt_att) / abs(cs_nt_att)
  if (gap > 0.1) {
    issues <- c(issues, sprintf(
      "SA aggregate differs from CS (never-treated) by %.0f%%: compare samples and never-treated coding",
      100 * gap))
  }
  cat("SA Reliability Diagnostic:\n")
  if (length(issues) == 0) cat("  No issues found.\n")
  for (iss in issues) cat(sprintf("  - %s\n", iss))
  invisible(list(issues = issues, sa_att = sa_att, gap = gap))
}

# aggregate() re-reads the data the SA model was fitted on, so that data
# frame must still contain g_sa (re-create it if mpdta was reloaded)
mpdta$g_sa <- ifelse(mpdta$first.treat == 0, Inf, mpdta$first.treat)
diagnose_sa_reliability(sa_out, cs_nt_att = -0.03995)
```

Common causes of a gap: never-treated coded `NA` in SA (rows dropped), covariates in one model only, CS with not-yet-treated controls, or dropped collinear terms.

### Estimator Failure / Fallback Decision Tree

```
Estimator failed or unreliable?
│
├─ CS failed or gave odd results
│   ├─ "gname ... is not numeric" → as.numeric(); 0 for never-treated
│   ├─ Fewer units than expected → unbalanced panel; BJS/Gardner, or allow_unbalanced_panel = TRUE (noisier)
│   ├─ Never-treated coded NA → recode to 0 (NA rows are dropped)
│   ├─ Few never-treated units → control_group = "notyettreated"
│   └─ Fallback: SA or Gardner
│
├─ SA failed / non-PSD VCOV
│   ├─ Tiny cohorts → drop them (report) or bin with sunab(bin.rel = )
│   ├─ No never-treated units → last-treated cohort as control, drop periods >= its adoption
│   └─ Fallback: CS
│
├─ BJS failed
│   ├─ "Pretrends not found in event_time" → request only existing leads
│   ├─ Error with a time-invariant covariate → use i(year, x, ref = first_year)
│   └─ Fallback: Gardner (same estimand) or CS
│
├─ Gardner failed or dropped rows
│   ├─ nobs() smaller than the data → run with fixef.rm = "none" (did2s_keep_all)
│   ├─ Missing treatment column → D = as.integer(g > 0 & time >= g)
│   └─ Fallback: BJS (same estimand) or CS
│
└─ Estimators disagree substantially
    ├─ Compare matched pairs first (CS-NT vs SA, BJS vs Gardner)
    ├─ Report the range and the estimands
    └─ Keep the primary estimator chosen before seeing results
```

> Estimator failure is often informative about data structure (small cohorts, panel gaps, collinearity). Diagnose the failure before switching estimators.

---

## Robustness Grid

Fix the main specification and report it first. A robustness grid then reruns it with one choice changed per row, so the reader sees how much the estimate depends on each choice. Report every row, including rows that failed. Choosing the specification after seeing the grid is specification searching.

With the MCP, call `did_robustness` with the main specification's arguments. Without it, loop over the changed arguments of `att_gt`. Every row runs under the same seed, so each row is reproducible. Rows that keep the main specification's units and clusters also reuse its bootstrap weights, so their standard errors differ only through the change; rows that change the sample or the cluster variable draw different weights.

```r
library(did)
data(mpdta)
mpdta$state <- mpdta$countyreal %/% 1000   # the level treatment was assigned at

# The main specification
base <- list(yname = "lemp", tname = "year", idname = "countyreal",
             gname = "first.treat", data = mpdta, xformla = ~ lpop,
             control_group = "notyettreated", anticipation = 0,
             est_method = "dr", clustervars = "state",
             base_period = "universal", bstrap = TRUE, cband = TRUE)
seed <- 20260101

# One change per row; every other argument stays as in `base`
changes <- list(
  "base specification"           = list(),
  "control_group = nevertreated" = list(control_group = "nevertreated"),
  "anticipation = 1"             = list(anticipation = 1),
  "no covariates"                = list(xformla = ~ 1),
  "est_method = ipw"             = list(est_method = "ipw"),
  "est_method = reg"             = list(est_method = "reg"),
  "cluster_var = countyreal"     = list(clustervars = "countyreal"))
# Without a cohort, the target becomes the remaining cohorts' ATT
for (g in sort(setdiff(unique(mpdta$first.treat), 0))) {
  changes[[paste("without cohort", g)]] <- list(data = mpdta[mpdta$first.treat != g, ])
}

grid_row <- function(change) {
  args <- base
  args[names(change)] <- change   # not modifyList(): it would merge data frames
  set.seed(seed)
  fit <- tryCatch({
    gt <- do.call(att_gt, args)
    list(gt = gt, simple = aggte(gt, type = "simple"))
  }, error = function(e) e)
  if (inherits(fit, "error")) {
    return(data.frame(att = NA_real_, se = NA_real_, cohorts = NA_character_,
                      error = conditionMessage(fit)))
  }
  post <- fit$gt$t >= fit$gt$group   # the cells the overall ATT averages
  data.frame(att = fit$simple$overall.att, se = fit$simple$overall.se,
             cohorts = paste(sort(unique(fit$gt$group[post])), collapse = " "),
             error = NA_character_)
}
grid <- cbind(change = names(changes), do.call(rbind, lapply(changes, grid_row)),
              row.names = NULL)
grid$ci_lower <- grid$att - qnorm(0.975) * grid$se
grid$ci_upper <- grid$att + qnorm(0.975) * grid$se
grid$same_target <- grid$cohorts == grid$cohorts[1]   # the main estimate's cohorts
grid$diff_from_base <- grid$att - grid$att[1]
grid
```

Add the other estimators' overall ATTs, with the same outcome, covariates and clustering, from the [Multi-Estimator Comparison Template](#multi-estimator-comparison-template) and [Covariate Syntax Across Estimators](#covariate-syntax-across-estimators) (for `sunab`, `i(year, lpop, ref = 2003)`); `staggered` takes no covariates and cannot cluster.

On `mpdta` the main estimate is -0.0414. Rows that keep its target stay between -0.0418 (never-treated comparison group) and -0.0398 (no covariates). Rows that change the target give -0.0241 without cohort 2004, -0.0510 without 2006, -0.0523 without 2007, and -0.0455 with `anticipation = 1`, which loses cohort 2004 (compare it with -0.0241). No row changes sign. The 95% CI includes zero for `anticipation = 1` and without cohort 2007, and with `did` before 2.5 also without cohort 2004.

How to read it:

- **Compare rows with the same target.** A row without a cohort, and the `anticipation = 1` row on `mpdta`, estimate the overall ATT of other cohorts (`same_target` is `FALSE`). Compare such a row with an estimate for the same cohorts, not with the main estimate. The MCP marks these rows and summarizes them apart.
- **Flag** a row with the opposite sign, and a row whose 95% CI includes zero when the main one's excludes it, or the reverse. Say what the row changed.
- **Rows are not separate tests.** They share the data, so when the main CI is close to zero some rows will cross it even if every specification is valid. For each flagged row, say whether the estimate moved toward zero or the interval widened (fewer units or treated clusters). A row's CI does not test its difference from the main estimate.
- **The cluster row** changes only the standard error, provided the cluster column has no missing values (`did` drops rows with a missing cluster value). The unit-level row shows how much clustering matters; it is not an alternative standard error to report.
- **A row without a cohort** estimates the remaining cohorts' overall ATT. A large change means that cohort's effects differ from the rest's (often because it is observed at longer exposures) and carry much weight; it is not evidence against the main estimate. With not-yet-treated controls, leaving a cohort out also removes it from earlier cohorts' comparison group. Without never-treated units, `did` and `sunab` use the last-treated cohort as the comparison group, not part of the target: leaving it out makes the next cohort the comparison group and drops the periods from its adoption on.
- **`anticipation = 1`** moves each cohort's base period to the last period before g - 1 and, with not-yet-treated controls, uses as controls only cohorts untreated through t + 1. A cohort first treated in the second sample period has no base period and is left out, so the row estimates the remaining cohorts' ATT.
- **Estimator rows** estimate the same overall ATT in a balanced panel but rest on different comparison groups and assumptions, and each package computes its own standard error. Compare them by their estimates more than by their intervals.
- **The base period is not a row.** For post-treatment periods, `did` compares each period with the last period before g - anticipation under either `base_period`, so the overall ATT is the same. With `did` before 2.5, treat a row whose warnings include "internal 2x2 DiD" as failed: those versions can count a failed post-treatment cell as 0 in the overall ATT.

## Common Pitfalls

1. **Wrong never-treated coding**: `0` for `did`/`didimputation`, `Inf` for `sunab`/`staggered`. `NA` is dropped by `did` and `sunab`; `0` breaks `staggered` silently.
2. **Unbalanced panels with CS**: `att_gt()` drops every unit with a gap (5% missing rows removed 111 of 500 `mpdta` units). `allow_unbalanced_panel = TRUE` keeps them but uses noisier repeated cross-section estimators (SE 0.044 instead of 0.015 there).
3. **Missing treatment indicator for Gardner**: `did2s` needs an explicit 0/1 column; `mpdta$treat` is an ever-treated flag, not this indicator.
4. **did2s dropping units**: run it with `fixef.rm = "none"` ([Section 4](#keep-every-fixed-effect)).
5. **Confusing `gname` with treatment**: `gname` is the adoption period; the treatment indicator is 0/1 by unit-period.
6. **Finite never-treated sentinels**: normalize known never-treated units (e.g. 9999) before estimation.
7. **Small/singleton cohorts with SA**: check cohort sizes; drop or bin, do not merge.
8. **Non-PSD VCOV from fixest**: keep clustered standard errors; drop tiny cohorts or bin distant periods.
9. **Varying base period in Steps 4-5**: use `base_period = "universal"` for CS event studies passed to pretrends or HonestDiD (the MCP refuses varying-base event studies there). Use CS or SA, not did2s or staggered, for the pre-period coefficients.
10. **Time-invariant covariates next to unit fixed effects**: SA drops them, BJS and Gardner error. Interact with time.
11. **Comparing different estimands**: compare package aggregations, never an unweighted mean of event-time coefficients.
12. **Clustering at the wrong level**: cluster at the level of treatment assignment ([Clustering](#clustering-standard-errors)).
13. **Always-treated units**: drop units first treated at or before the first period before every estimator ([Before Any Estimator](#before-any-estimator-drop-always-treated-units)).

---

## Clustering Standard Errors

This is the single clustering table for the skill; other guides link here.

### Principle

Cluster at the **level of treatment assignment**, not the level of observation. If a policy is set by states and the data are counties, cluster by state: counties in a state share the assignment and its shocks.

### Per-Estimator Clustering Syntax

| Estimator | Argument | Example | Notes |
|-----------|----------|---------|-------|
| CS (`did`) | `clustervars` | `att_gt(..., clustervars = "state")` | One column name. `did` 2.5.0 and later cluster with or without the bootstrap; earlier versions need `bstrap = TRUE` and otherwise ignore it (warning). |
| SA (`fixest`) | `cluster` | `feols(..., cluster = ~state)` | Formula; `~state + year` gives two-way clustering. |
| BJS (`didimputation`) | `cluster_var` | `did_imputation(..., cluster_var = "state")` | Defaults to `idname`. |
| Gardner (`did2s`) | `cluster_var` | `did2s(..., cluster_var = "state")` | Required argument. |
| `staggered` | — | — | Design-based standard errors; no clustering argument. |

**CS covariance for Steps 4-5.** `aggte()` returns standard errors but no covariance matrix. Build it from the influence function. When clustering above the unit, combine the influence function within clusters as the installed `did` does. `did` 2.5.0 and later sum it within each cluster and divide by n², the squared number of units: the standard cluster-robust form, used both by the bootstrap and by the analytical standard errors. Earlier versions average it within each cluster and divide by G², the squared number of clusters, and cluster only with the bootstrap. The two rules agree when every cluster has the same number of units. `cs_out$DIDparams$cluster_vector` holds one cluster per unit, in the row order of the influence function:

```r
did_sums <- utils::packageVersion("did") >= "2.5.0"

cs_event_vcov <- function(cs_es, cluster = NULL) {
  inf <- cs_es$inf.function$dynamic.inf.func.e   # one row per unit
  n <- nrow(inf)
  if (is.null(cluster)) return(crossprod(inf) / n^2)
  sums <- rowsum(inf, cluster)
  if (did_sums) return(crossprod(sums) / n^2)    # did >= 2.5.0
  means <- sums / as.vector(rowsum(rep(1, n), cluster))
  crossprod(means) / nrow(means)^2               # older did: G = nrow(means)
}

# Cluster if att_gt() ran with a coarser clustervars; older did honours it
# only with bstrap = TRUE
cl <- cs_out$DIDparams$cluster_vector
use_cluster <- length(unique(cl)) < length(cl) &&
  (did_sums || isTRUE(cs_out$DIDparams$bstrap))
V <- cs_event_vcov(cs_es, cluster = if (use_cluster) cl)
```

On `mpdta` clustered by state (`countyreal %/% 1000`: 29 states of 3 to 46 counties), these standard errors equalled `did` 2.5.1's analytical clustered standard errors (`bstrap = FALSE`) and came within about 10% of its clustered bootstrap standard errors (20,000 draws; bootstrap standard errors vary with the seed). Under `did` 2.3.0, cluster means came within about 20% of its bootstrap standard errors, while cluster sums gave as little as half of them. With older `did` and `bstrap = FALSE`, the cluster variable is ignored (with a warning), so the unit-level covariance is the right one; the MCP then reports `vcov_source = "influence_function_unit_level"`.

### Clustering at the Assignment Level

Run `did_profile_design` (or `assignment_levels()` in [Step 1](did-step-1-treatment-structure.md#assignment-level-and-clustering)) first. If it names a column such as `state`, pass it to every estimator, say so in the write-up, and report the number of treated clusters. Check each package's installed help before writing the argument (`Rscript skill/scripts/package-doc.R <pkg> <topic>`):

| Estimator | Call |
|---|---|
| `did` | `att_gt(..., clustervars = "state")`. The installed help (2.3.0) describes a vector that includes `idname`, but 2.3.0 errors on a vector of length 2 (checked on `mpdta`), so pass the single column. With `did` 2.5.0 and later this clusters with or without the bootstrap; older versions cluster only with `bstrap = TRUE` |
| `fixest` (SA) | `feols(..., cluster = ~state)` |
| `didimputation` | `did_imputation(..., cluster_var = "state")` |
| `did2s` | `did2s(..., cluster_var = "state")` |
| `staggered` | no argument; its standard errors are design-based and cannot cluster. Report it as unclustered, and do not use it as a clustered check |

In the MCP, `cluster_var` does this for `did_estimate` and `did_compare_estimators`; the unit-level default is applied otherwise.

### Few-Cluster Problem

With few treated clusters, cluster-robust standard errors are too small. The count that matters is **treated** clusters (never-treated clusters do not help), overall and at each event time. The MCP counts them in `clusters.n_treated_clusters` and notes fewer than 10 (`few_threshold`). Rules of thumb:

| Treated Clusters | Reliability | Action |
|-----------------|-------------|--------|
| >= 50 | Reliable | Cluster-robust standard errors |
| 30 - 50 | Moderate | Generally fine; check with a wild cluster bootstrap if available |
| 10 - 30 | Caution | Cluster-robust SEs may over-reject; use a wild cluster bootstrap or randomization inference |
| < 10 | Unreliable | Say that the standard errors can be too small (Conley and Taber 2011; MacKinnon and Webb 2017). Use a wild cluster bootstrap or randomization inference, which this toolkit does not ship; aggregate to the assignment level; or treat common shocks as a parallel-trends violation and bound them with HonestDiD |

### Wild Cluster Bootstrap

`fwildclusterboot` was archived from CRAN on 2024-05-29 and is not installed here, so this skill ships no tested wild-bootstrap recipe. If you need one, install a maintained source of the package, run its own examples first, and record the version. Randomization inference (permuting adoption dates across clusters) is an alternative when assignment is exchangeable.

### Event-Time Composition

Late event times rest on few cohorts, and with clustering on few clusters. In `mpdta` (cohorts 2004, 2006, 2007), `e = 0` has 191 treated counties from all three cohorts, `e = 1` has 60 from two, and `e = 2` and `e = 3` have 20 from the 2004 cohort alone; clustered by state, `e = 1` rests on 4 treated states and `e = 2, 3` on 1. The tool reports this as `event_composition` (cohorts, `n_treated_units`, `n_treated_clusters` per event time), counted in the sample the estimator used (`cs` the rows `did` kept, `staggered` the rows its balancing keeps, each saying how many units were left out; cohorts `did` did not estimate count as untreated), and warns when an event time has fewer than 10 treated clusters. Read a late-horizon coefficient as one cohort's effect, not an average over adopters, and do not compare early and late horizons as dynamics of one population. See also [Compositional Effects](#compositional-effects-in-cs-dynamic-aggregation).

### What Agreement Between Estimators Shows

The five estimators use the same data, the same treatment timing and the same parallel-trends assumption (with different comparison groups and weights). Agreement among them is therefore a robustness check on functional form and weighting, not independent confirmation of the identifying assumption: a violation of parallel trends moves all of them together. Say that when you report agreement, and keep Steps 4-5 as the check on the assumption itself.

### Two-Way Clustering

```r
# fixest supports multi-way clustering
mpdta$g_sa <- ifelse(mpdta$first.treat == 0, Inf, mpdta$first.treat)
sa_2way <- feols(lemp ~ sunab(g_sa, year) | countyreal + year,
                 data = mpdta, cluster = ~countyreal + year)
```

Two-way clustering needs many clusters in both dimensions. `mpdta` has five years: fixest reports a non-PSD VCOV and the ATT standard error drops from 0.0118 to 0.0062, which is not credible. `did::att_gt()` accepts a single cluster variable in version 2.3.0; `clustervars = c("state", "year")` errors.

---

## Iterative Parallel Trends Workflow

This section implements Sant'Anna's practitioner checklist Items 4-8: start from unconditional parallel trends and add covariates only for a substantive reason and with adequate overlap.

### Step A: Assess Selection Mechanisms

Before choosing between unconditional and conditional parallel trends, ask: **why do units receive treatment at different times?**

| Question | If YES → | If NO → |
|----------|----------|---------|
| Is treatment timing effectively random (lottery, administrative cutoff)? | Unconditional PT likely holds. Skip to Step B. | Continue assessment. |
| Do observable characteristics predict treatment timing? | Conditioning on covariates may be needed. | Unconditional PT may suffice. |
| Are there known confounders that affect both timing and outcome trends? | Conditional PT required. Go to Step C. | Unconditional PT may suffice. |

**Quick diagnostic**: compare baseline covariate means across cohorts.

```r
library(did)
library(dplyr)

data(mpdta)

baseline <- mpdta %>%
  filter(year == min(year)) %>%
  group_by(first.treat) %>%
  summarise(n = n(), mean_lpop = mean(lpop), sd_lpop = sd(lpop),
            .groups = "drop")
print(baseline)
```

**Decision rule**: standardized differences below 0.1 suggest timing is unrelated to that covariate; above 0.25, consider conditional PT (Steps C-D).

### Step B: Estimate Without Covariates First

```r
cs_uncond <- att_gt(
  yname = "lemp", tname = "year", idname = "countyreal",
  gname = "first.treat", data = mpdta,
  base_period = "universal", xformla = ~1,
  bstrap = FALSE, cband = FALSE)

cs_es_uncond <- aggte(cs_uncond, type = "dynamic")
summary(cs_es_uncond)
ggdid(cs_es_uncond, title = "Event Study: Unconditional PT")
```

**Decision rule**:
- If pre-treatment coefficients are near zero AND the selection assessment (Step A) supports unconditional PT → report the unconditional estimates (with Steps 4-5).
- If pre-treatment coefficients trend or the selection story suggests confounding → Steps C-D.

### Step C: Check Covariate Overlap

Standardized mean differences in base R (the `cobalt` package offers more, but it is not installed here):

```r
smd <- function(x, d) {
  (mean(x[d == 1]) - mean(x[d == 0])) /
    sqrt((var(x[d == 1]) + var(x[d == 0])) / 2)
}

baseline_data <- mpdta[mpdta$year == min(mpdta$year), ]
baseline_data$ever_treated <- as.integer(baseline_data$first.treat > 0)
smd(baseline_data$lpop, baseline_data$ever_treated)   # 0.27 on mpdta
```

| Std. Mean Diff | Quality | Action |
|----------------|---------|--------|
| < 0.10 | Good | Conditioning unlikely to change results much |
| 0.10 - 0.25 | Moderate | Conditioning may improve estimates |
| 0.25 - 0.50 | Caution | Conditioning important; check overlap carefully |
| > 0.50 | Severe | Poor overlap; doubly robust estimates may extrapolate; consider trimming |

**Propensity score overlap check:**

```r
library(ggplot2)

baseline_data$pscore <- predict(
  glm(ever_treated ~ lpop, data = baseline_data, family = binomial),
  type = "response")

ggplot(baseline_data, aes(x = pscore, fill = factor(ever_treated))) +
  geom_density(alpha = 0.5) +
  labs(title = "Propensity Score Overlap",
       x = "Propensity Score", fill = "Ever Treated") +
  theme_minimal()

extreme <- mean(baseline_data$pscore < 0.05 | baseline_data$pscore > 0.95)
if (extreme > 0.10) {
  warning(sprintf("%.0f%% of units have extreme propensity scores (< 0.05 or > 0.95). Consider trimming.",
                  100 * extreme))
}
```

**If overlap is poor** (>10% of units with extreme propensity scores):
1. Trim the sample to the common support region
2. Use fewer covariates (the most theoretically important ones)
3. Report sensitivity of results to trimming choices

### Step D: Re-Estimate with Covariates

```r
cs_cond <- att_gt(
  yname = "lemp", tname = "year", idname = "countyreal",
  gname = "first.treat", data = mpdta,
  base_period = "universal", xformla = ~ lpop, est_method = "dr",
  bstrap = FALSE, cband = FALSE)

cs_es_cond <- aggte(cs_cond, type = "dynamic")
summary(cs_es_cond)

uncond_att <- aggte(cs_uncond, type = "simple")
cond_att   <- aggte(cs_cond, type = "simple")
cat(sprintf("Unconditional ATT: %.4f (SE: %.4f)\n",
            uncond_att$overall.att, uncond_att$overall.se))   # -0.0400
cat(sprintf("Conditional ATT:   %.4f (SE: %.4f)\n",
            cond_att$overall.att, cond_att$overall.se))       # -0.0418
pct_change <- 100 * abs(cond_att$overall.att - uncond_att$overall.att) /
  abs(uncond_att$overall.att)
cat(sprintf("Relative change: %.1f%%\n", pct_change))
```

**Reporting guidance:**
- **Always report both** unconditional and conditional estimates
- If results are similar (relative change < 10%), prefer the simpler unconditional model
- If they differ substantially, discuss which PT assumption is more credible given the selection mechanism
- For the 2x2 case (single treatment date), also consider `DRDID::drdid()` (see `did-step-5-sensitivity-inference.md`, "DRDID: Doubly-Robust DiD with Covariates")

### Covariate Syntax Across Estimators

Time-invariant covariates are absorbed by unit fixed effects. CS conditions on them directly; the regression-based estimators need them interacted with time (reference: the first period). On `mpdta` with `lpop`:

```r
mpdta$g_sa <- ifelse(mpdta$first.treat == 0, Inf, mpdta$first.treat)
mpdta$D <- as.integer(mpdta$first.treat > 0 & mpdta$year >= mpdta$first.treat)

# CS: covariates in xformla (doubly robust)
cs_cov <- att_gt(yname = "lemp", tname = "year", idname = "countyreal",
                 gname = "first.treat", data = mpdta,
                 xformla = ~ lpop, bstrap = FALSE, cband = FALSE)

# SA: lpop alone would be dropped as collinear with the county FE
sa_cov <- feols(lemp ~ sunab(g_sa, year) + i(year, lpop, ref = 2003) |
                  countyreal + year, data = mpdta, cluster = ~countyreal)
aggregate(sa_cov, agg = "ATT")   # -0.0410

# BJS: same term in first_stage (lpop alone errors)
bjs_cov <- did_imputation(data = mpdta, yname = "lemp", gname = "first.treat",
                          tname = "year", idname = "countyreal",
                          first_stage = ~ i(year, lpop, ref = 2003) | countyreal + year)

# Gardner: same term in first_stage
gardner_cov <- did2s_keep_all(data = mpdta, yname = "lemp",
                              first_stage = ~ i(year, lpop, ref = 2003) | countyreal + year,
                              second_stage = ~ i(D, ref = 0), treatment = "D",
                              cluster_var = "countyreal", verbose = FALSE)
```

Write the reference year (here 2003, the first year) literally: inside the formula, a variable name is looked up as a data column. Time-varying covariates can enter directly, but only if treatment cannot affect them; otherwise use their pre-treatment values. **staggered** does not accept covariates.

### Step E: Pre-Test of Conditional Parallel Trends

`summary()` of an `att_gt()` result reports a Wald pre-test that all pre-treatment group-time ATTs are zero, conditional on `xformla` when covariates are used:

```r
cs_cond$Wpval     # 0.233 with lpop
cs_uncond$Wpval   # 0.168 without covariates
```

`did::conditional_did_pretest()` is no longer maintained and fails in `did` 2.3.0; do not use it.

**Interpretation:**
- High p-value: no evidence against (conditional) PT in the pre-periods
- Low p-value: evidence against it; covariates may not be sufficient
- A non-significant pre-test does NOT show that parallel trends holds; it may lack power. Complement it with Step 4 (power) and Step 5 (HonestDiD).
