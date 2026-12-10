# Step 4: Power Analysis for Pre-Trends (pretrends)

## Contents
- [Tool-Aware Path](#tool-aware-path)
- [pretrends: Power Analysis for Pre-Trend Tests](#pretrends-power-analysis-for-pre-trend-tests)
  - [Core Functions](#core-functions)
  - [Complete Example (Sun-Abraham)](#complete-example-sun-abraham)
  - [Power Analysis with Callaway-Sant'Anna (CS) Estimates](#power-analysis-with-callaway-santanna-cs-estimates)
  - [Handling a Singular Covariance Matrix](#handling-a-singular-covariance-matrix)
  - [Contextualizing the Detectable Slope](#contextualizing-the-detectable-slope)
  - [Joint Wald Test for Pre-Treatment Coefficients](#joint-wald-test-for-pre-treatment-coefficients)
  - [Pre-Period Window Selection](#pre-period-window-selection)
  - [Fundamentally Underpowered Analysis](#fundamentally-underpowered-analysis)

This step focuses on statistical power for pre-trend testing. Treat this file as the authoritative Step 4 workflow contract; `SKILL.md` should only route here. Step 5 uses the same event-study inputs (`betahat`, `sigma`, `tVec`).

## Tool-Aware Path

When `did-mcp` is registered, call `did_power_analysis` on an `event_study` handle (produced by `did_extract_event_study`) instead of running `pretrends::slope_for_power` manually.

- **Tool**: `did_power_analysis`
- **Inputs**: `event_study_id` (required), `target_powers` (default `[0.5, 0.8]`), `reference_period` (default: the omitted reference period recorded with the event study, -1 or -1 - anticipation for CS; always passed to pretrends), optional `target` (`overall_att`, the default of Step 5, `post_average` or `first_post`; sets the weights `l` used for the bias ratio), optional `seed` (default 20260101; the value used is returned as `seed_used`), optional `deltatrue` (a hypothesized trend, one value per event time, equal to `slope * (t - reference_period)` for a linear trend). Pre-periods are `t < reference_period`, post-periods `t > reference_period`. With `deltatrue`, the tool also runs `pretrends::pretrends()` and returns its `df_power` table.
- **Output**: `power_result_N` handle + `detectable_slopes` (one entry per target power), plus the optional `pretrends` payload. Each detectable slope carries `slope` (outcome units per period), `implied_bias` (the bias a linear violation of that slope would cause in the target) and `bias_ratio` (`|implied_bias| / |target estimate|`). The `target` block holds the weights `l_vec` and the target estimate. Report the slope first and the rating second; the weights follow [Contextualizing the Detectable Slope](#contextualizing-the-detectable-slope).
- **Refused input**: a CS event study estimated with `base_period = "varying"`. Re-run `did_estimate` with `base_period = "universal"`.
- **Warnings**: if the event study has `sigma_is_diagonal_fallback = true` (BJS and staggered; CS, SA and did2s carry a full covariance), off-diagonal covariance is ignored. The pre-period coefficients of did2s and staggered are not comparable placebo estimates (did2s puts the pre-treatment observations in its first stage; staggered assumes random treatment timing), so use a `cs` or `sa` event study for Step 4. Report these caveats.

**Common route**: `did_estimate` → `did_extract_event_study` → `did_power_analysis`. Plumb the `event_study_1` handle in, not a raw estimate.

The `pretrends` recipes and diagnostics below are the **code-gen fallback** when the MCP is not registered.

## pretrends: Power Analysis for Pre-Trend Tests

### Installation

`pretrends` is on GitHub only (no release since early 2024):

```r
# install.packages("remotes")
remotes::install_github("jonathandroth/pretrends")
```

### Core Functions

**`slope_for_power(sigma, targetPower = 0.5, tVec, referencePeriod = 0, prePeriodIndices = which(tVec < referencePeriod))`**

Finds the slope of the linear trend `slope * (t - referencePeriod)` that a pre-test would detect with probability `targetPower`. The pre-test rejects when **any** pre-period coefficient has |t| > 1.96. This is not a joint Wald or F test: on the `mpdta` SA event study, the joint Wald test has only 29% power at the slope where the any-|t| test has 50%. There is no `alpha` argument.

- `sigma`: covariance of the event-study coefficients (full matrix, not `diag(se^2)`)
- `tVec`: relative times of the coefficients, excluding the reference period
- `referencePeriod`: always pass the event study's omitted reference period: `-1`, or `-1 - anticipation` for CS with anticipation. The default 0 shifts the trend and treats `t = 0` as the reference.

**`pretrends(betahat, sigma, deltatrue, tVec, referencePeriod = 0, prePeriodIndices, postPeriodIndices)`**

Power, Bayes factor and likelihood ratio of the pre-test against a hypothesized violation `deltatrue`, and the expected post-period bias after passing the pre-test (`df_eventplot$meanAfterPretesting`).

- `deltatrue`: the hypothesized violation at every `tVec`. For the trend found by `slope_for_power()`, use `slope * (tVec - referencePeriod)` (`slope * (tVec + 1)` for reference -1). `slope * tVec` describes a different trend and gives 78% power instead of 50%.
- Pass the same `referencePeriod` here; with the default 0, `t = 0` is dropped from the post-periods.

### Complete Example (Sun-Abraham)

```r
library(fixest)
library(pretrends)
library(did)   # mpdta

data(mpdta)
# sunab() drops rows where the cohort is NA: never-treated must be Inf
mpdta$g_sa <- ifelse(mpdta$first.treat == 0, Inf, mpdta$first.treat)
sa_model <- feols(lemp ~ sunab(g_sa, year) | countyreal + year,
                  data = mpdta, cluster = ~countyreal)

# coef() and vcov() have different dimensions for sunab models;
# sunab_beta_vcv() returns matched coefficients and covariance
bv    <- HonestDiD:::sunab_beta_vcv(sa_model)
beta  <- as.numeric(bv$beta)
sigma <- bv$sigma
tVec  <- bv$cohorts            # -4 -3 -2 0 1 2 3 (e = -1 is the reference)

slope_50 <- slope_for_power(sigma = sigma, targetPower = 0.50,
                            tVec = tVec, referencePeriod = -1)
slope_80 <- slope_for_power(sigma = sigma, targetPower = 0.80,
                            tVec = tVec, referencePeriod = -1)
cat(sprintf("Slope detectable at 50%% power: %.4f\n", slope_50))   # 0.0140
cat(sprintf("Slope detectable at 80%% power: %.4f\n", slope_80))   # 0.021

# Power analysis for the 50%-power trend (zero at the reference period)
pt_results <- pretrends(betahat = beta, sigma = sigma, tVec = tVec,
                        referencePeriod = -1,
                        deltatrue = slope_50 * (tVec + 1))
print(pt_results$df_power)   # Power 0.50
print(pt_results$event_plot)
```

If you have only coefficient names such as `year::-4`, this helper recovers the relative times:

```r
extract_time_periods <- function(coef_names) {
  m <- regmatches(coef_names, regexec(".*::([+-]?[0-9]+)$", coef_names))
  if (all(lengths(m) > 1)) {
    tVec <- as.numeric(vapply(m, `[[`, character(1), 2))
    if (!any(is.na(tVec))) return(tVec)
  }
  stop("Could not parse relative-time periods from coefficient names.")
}
extract_time_periods(names(coef(sa_model)))
```

### Power Analysis with Callaway-Sant'Anna (CS) Estimates

`aggte()` returns standard errors but no covariance matrix. Build the covariance from the influence function, use a universal base period (with `"varying"`, pre-period coefficients are period-to-period changes; the MCP refuses them), and drop the reference period:

```r
library(did)
library(pretrends)

data(mpdta)

cs_out <- att_gt(yname = "lemp", tname = "year", idname = "countyreal",
                 gname = "first.treat", data = mpdta,
                 control_group = "notyettreated",
                 base_period = "universal",      # coefficients relative to e = -1
                 bstrap = FALSE, cband = FALSE)
cs_es <- aggte(cs_out, type = "dynamic", bstrap = FALSE, cband = FALSE)
stopifnot(cs_out$DIDparams$base_period == "universal")

# Covariance of the event-study coefficients from the influence function.
# When clustering above the unit, pass cluster = cs_out$DIDparams$cluster_vector
# (Step 3, "Clustering Standard Errors", says when): cluster sums over n^2 with
# did >= 2.5.0 and cluster means over G^2 with older did, as each version's own
# standard errors do.
cs_event_vcov <- function(cs_es, cluster = NULL) {
  inf <- cs_es$inf.function$dynamic.inf.func.e   # one row per unit
  n <- nrow(inf)
  if (is.null(cluster)) return(crossprod(inf) / n^2)
  sums <- rowsum(inf, cluster)
  if (utils::packageVersion("did") >= "2.5.0") return(crossprod(sums) / n^2)
  means <- sums / as.vector(rowsum(rep(1, n), cluster))
  crossprod(means) / nrow(means)^2
}
V <- cs_event_vcov(cs_es)

# Drop the omitted reference period, which is fixed at 0
ref     <- -1 - cs_out$DIDparams$anticipation   # -1 without anticipation
keep    <- cs_es$egt != ref
betahat <- cs_es$att.egt[keep]
tVec    <- cs_es$egt[keep]
sigma   <- V[keep, keep]

slope_50 <- slope_for_power(sigma = sigma, targetPower = 0.50,
                            tVec = tVec, referencePeriod = ref)
cat(sprintf("Detectable slope at 50%% power: %.4f\n", slope_50))   # 0.0136

pt_results <- pretrends(betahat = betahat, sigma = sigma, tVec = tVec,
                        referencePeriod = ref,
                        deltatrue = slope_50 * (tVec - ref))
print(pt_results$event_plot)
```

> **Do not use `diag(se^2)`.** Event-study coefficients are correlated (up to 0.73 on `mpdta`). With the diagonal, the 50%-power slope here is 0.0108 instead of 0.0136, and in Step 5 the original confidence interval for the post-period average is 32% too narrow. BJS and staggered report only standard errors; if you must use them, label the result as a diagonal approximation.

### Handling a Singular Covariance Matrix

- **The reference period**: with a universal base, the reference period (`e = -1`, or `-1 - anticipation`) is 0 with zero variance. Drop it, as above.
- **Other zero rows**: a cohort with one unit, or an event time reached by no informative cohort, can give zero or `NA` variance. Drop those event times (or the tiny cohort, then re-estimate) and report it.
- CS prints "Not returning pre-test Wald statistic due to singular covariance matrix" when pre-period group-time estimates have zero variance; the causes are the same.

```r
v <- diag(sigma)
ok <- is.finite(v) & v > 0
betahat <- betahat[ok]; tVec <- tVec[ok]; sigma <- sigma[ok, ok, drop = FALSE]
stopifnot(min(eigen(sigma, symmetric = TRUE, only.values = TRUE)$values) > 0)
```

### Interpreting Power Results

| Power against a trend you consider important | Interpretation |
|-------------|---------------|
| > 80% | A pre-test pass is informative about trends of that size |
| 50-80% | Some ability to detect; not highly reassuring |
| < 50% | "No significant pre-trend" says little about trends of that size |

**Key question**: is the trend detectable with reasonable power small relative to the treatment effect? If a trend that would go unnoticed half the time implies a bias comparable to the effect, the pre-test has limited value.

### Contextualizing the Detectable Slope

Report the detectable slope first, in outcome units per period, then say what it would do to the quantity you will report. A linear violation `slope * (t - ref)` biases the event-study coefficient at post-period `e` by `slope * (e - ref)`. A target `sum_e l_e * beta_e` is therefore biased by

```text
implied_bias = slope * sum_e l_e * (e - ref)        bias_ratio = |implied_bias| / |sum_e l_e * beta_e|
```

Use the same weights `l` as Step 5. For the default target, the overall ATT, `l_e` is the share of treated units observed at post-period `e >= 0` (anticipation periods between the reference and 0 get weight 0). With equal weights this is `post_average`; with one weight on `e = 0` it is `first_post`. The weights matter: early event times rest on many cohorts and late ones on few, so equal weights overstate the bias of the overall ATT. `did_power_analysis` returns `implied_bias` and `bias_ratio` for its `target`, with `notes` when an event window (`max_e`) cut post event times from the target or the default fell back to equal weights; report them.

```r
# Treated units observed at each event time: the weights of the overall ATT.
# Pass the sample the estimator used, without always-treated units (Step 3): for
# CS the rows did kept (cs$DIDparams$data, counting cohorts outside cs$group as
# untreated), for staggered its balanced panel, for SA without never-treated
# units the periods before the last cohort is treated.
# With yname, rows without an outcome do not count (as in did_estimate).
treated_units_by_event_time <- function(data, idname, tname, gname, event_times,
                                        yname = NULL) {
  if (!is.null(yname)) data <- data[!is.na(data[[yname]]), , drop = FALSE]
  g <- data[[gname]]
  treated <- !is.na(g) & is.finite(g) & g > 0
  e <- data[[tname]][treated] - g[treated]
  ids <- data[[idname]][treated]
  vapply(event_times, function(k) length(unique(ids[e == k])), numeric(1))
}

# n_treated: treated units at each element of tVec; NULL gives equal weights
assess_power_context <- function(slope, betahat, tVec, referencePeriod = -1,
                                 n_treated = NULL) {
  post <- tVec >= 0                              # e = 0, 1, ...
  w <- if (is.null(n_treated)) rep(1, sum(post)) else n_treated[post]
  l <- w / sum(w)                                # target weights
  target_est <- sum(l * betahat[post])
  implied_bias <- abs(slope) * sum(l * (tVec[post] - referencePeriod))
  bias_ratio <- implied_bias / abs(target_est)

  quality <- if (bias_ratio < 0.05) "EXCELLENT" else
    if (bias_ratio < 0.25) "GOOD" else
    if (bias_ratio < 1.0) "MODERATE" else "POOR"

  cat(sprintf("Detectable slope (outcome units per period): %.4f\n", slope))
  cat(sprintf("Implied bias of the target:        %.4f\n", implied_bias))
  cat(sprintf("Estimated target:                  %.4f\n", target_est))
  cat(sprintf("Bias ratio (bias / |estimate|):    %.2f\n", bias_ratio))
  cat(sprintf("Power quality:                     %s\n", quality))
  if (quality == "POOR") {
    cat("A violation large enough to explain the whole estimate passes the\n")
    cat("pre-test half the time: a non-significant pre-test is uninformative.\n")
  }
  invisible(list(implied_bias = implied_bias, bias_ratio = bias_ratio,
                 target_estimate = target_est, quality = quality))
}

n_treated <- treated_units_by_event_time(mpdta, "countyreal", "year", "first.treat", tVec)
assess_power_context(slope_50, betahat, tVec, referencePeriod = ref,
                     n_treated = n_treated)
# mpdta (CS, not-yet-treated, county-level SEs): slope 0.0136, treated units
# 191, 60, 20, 20 at e = 0..3 -> implied bias 0.021, target -0.040,
# bias ratio 0.53 -> MODERATE.
# Clustered by state (docs/examples/mpdta): slope 0.0227, implied bias 0.035,
# bias ratio 0.89 -> MODERATE, close to POOR.
```

**Relative power thresholds** (heuristics; "bias ratio" as defined above):

| Bias ratio | Power Quality | Implication |
|---------------|---------------|-------------|
| < 0.05 | Excellent | Detects violations far smaller than the effect |
| 0.05 - 0.25 | Good | Good power relative to the effect |
| 0.25 - 1 | Moderate | Undetected violations could be a sizable share of the effect |
| > 1 | Poor | Pre-test is uninformative; non-rejection does not support parallel trends |

### Joint Wald Test for Pre-Treatment Coefficients

A joint test that all pre-treatment coefficients are zero complements the power analysis. It is a different test from the any-|t| > 1.96 rule behind `slope_for_power()`, so its power differs.

```r
joint_pretrends_test <- function(betahat_pre, sigma_pre, alpha = 0.05) {
  k <- length(betahat_pre)
  t_stats <- betahat_pre / sqrt(diag(sigma_pre))
  sig_individual <- abs(t_stats) > qnorm(1 - alpha / 2)
  wald <- as.numeric(t(betahat_pre) %*% solve(sigma_pre) %*% betahat_pre)
  p_value <- pchisq(wald, df = k, lower.tail = FALSE)

  cat(sprintf("Individual tests: %d/%d significant at alpha=%.2f\n",
              sum(sig_individual), k, alpha))
  cat(sprintf("Joint Wald test: chi2(%d) = %.3f, p = %.4f\n", k, wald, p_value))
  if (p_value < alpha) {
    cat("Pre-period coefficients are jointly significant.\n")
  } else {
    cat("No significant pre-trends (check power before concluding).\n")
  }
  invisible(list(individual_significant = sig_individual, wald = wald,
                 p_value = p_value))
}

pre_idx <- which(tVec < ref)
joint_pretrends_test(betahat[pre_idx], sigma[pre_idx, pre_idx])
# mpdta (CS, not-yet-treated): chi2(3) = 5.69, p = 0.128
```

### Pre-Period Window Selection

The cohorts that contribute change across event times (see "Compositional Effects in CS Dynamic Aggregation" in `did-step-3-estimation.md`). Long leads may rest on one or two cohorts and be noisy. This affects both the joint test and `slope_for_power()`.

Fix the pre-period window before looking at the tests (for example, the leads reached by most cohorts), and report the full window as well. Do not pick the window whose test passes.

```r
pre_idx_full <- which(tVec < ref)
pre_idx_near <- which(tVec >= -3 & tVec < ref)   # pre-specified shorter window

cat("=== Full pre-period window ===\n")
joint_pretrends_test(betahat[pre_idx_full], sigma[pre_idx_full, pre_idx_full])
cat("\n=== Pre-specified shorter window ===\n")
joint_pretrends_test(betahat[pre_idx_near], sigma[pre_idx_near, pre_idx_near])

slope_full <- slope_for_power(sigma = sigma[pre_idx_full, pre_idx_full],
                              targetPower = 0.50, tVec = tVec[pre_idx_full],
                              referencePeriod = ref)
slope_near <- slope_for_power(sigma = sigma[pre_idx_near, pre_idx_near],
                              targetPower = 0.50, tVec = tVec[pre_idx_near],
                              referencePeriod = ref)
cat(sprintf("Detectable slope (full window):    %.4f\n", slope_full))
cat(sprintf("Detectable slope (shorter window): %.4f\n", slope_near))
```

**Interpretation:**

| Full window | Shorter window | Interpretation |
|-------------|-------------|----------------|
| Rejects | Passes | The rejection comes from long leads. Report both. Check with `diagnose_composition()` (Step 3) whether those leads rest on few cohorts; a violation at long leads is still a violation. |
| Rejects | Rejects | Pre-trend concern across horizons. |
| Passes | Passes | No pre-trend evidence; check power. |
| Passes | Rejects | Investigate the near-period estimates. |

A shorter window has fewer leads and usually less power, so a pass there is weaker evidence than a pass on the full window.

### Comprehensive Pre-Trends Assessment

1. **Visual**: plot pre-treatment coefficients with confidence intervals; look for systematic patterns.
2. **Joint test**: are the pre-treatment coefficients jointly zero?
3. **Power**: detectable slopes at 50% and 80% power.
4. **Context**: the bias ratio of the detectable slope.

If the joint test rejects: parallel trends is questionable. Consider alternative identification, different control groups, or covariate adjustment.

If the joint test passes but power is low: the pass does not validate parallel trends. Report the power analysis prominently.

If the joint test passes and power is high: stronger (not conclusive) evidence for parallel trends. Proceed to Step 5.

### Fundamentally Underpowered Analysis

When `assess_power_context()` returns `POOR` (bias ratio > 1), a linear violation large enough to explain the whole estimate passes the pre-test at least half the time. The non-rejection then provides essentially no reassurance.

**What to report:**

> "The pre-trends test has limited power in this setting. A linear violation that would bias the average post-period effect by [X]% of its estimate passes the pre-test with probability 50%. The non-significant pre-test should not be interpreted as evidence supporting parallel trends."

**What to consider:**

1. **Aggregate to treatment level**: if units are finer than treatment assignment (e.g., counties within states), aggregating reduces noise.
2. **Longer pre-treatment window**: more pre-periods improve the power to detect a linear trend.
3. **Alternative outcomes**: a less noisy outcome may have better power.
4. **Sensitivity-first approach**: HonestDiD (Step 5) becomes the primary tool; report robust intervals and the breakdown value.
5. **Evidence assessment**: use `final_evidence_assessment()` (Step 5).

**Template for papers:**

```
We acknowledge that our pre-trends test has limited power: a linear violation
detected with only 50% probability would bias the average post-treatment
effect by [X]% of its estimate. We therefore emphasize the HonestDiD
sensitivity analysis: the effect remains significant as long as the
period-to-period changes in the post-treatment violation are at most [Mbar]
times the largest such change before treatment.
```

---
