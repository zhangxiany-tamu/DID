# Step 5: Sensitivity Analysis and Inference (HonestDiD + DRDID)

## Contents
- [Tool-Aware Path](#tool-aware-path)
- [Coefficient Extraction Cookbook](#coefficient-extraction-cookbook)
  - [From fixest / Sun-Abraham](#from-fixest--sun-abraham)
  - [From did / Callaway-Sant'Anna](#from-did--callaway-santanna)
  - [From Gardner / did2s](#from-gardner--did2s)
  - [From didimputation / BJS](#from-didimputation--bjs)
  - [Period Structure Validation](#period-structure-validation)
- [HonestDiD: Sensitivity Analysis](#honestdid-sensitivity-analysis)
  - [Choosing the Target](#choosing-the-target)
  - [Complete Example](#complete-example)
  - [Finding the Breakdown Value](#finding-the-breakdown-value)
  - [Breakdown Interpretation](#breakdown-interpretation)
  - [Smoothness Restrictions](#smoothness-restrictions)
  - [When the Baseline Effect Is Non-Significant](#when-the-baseline-effect-is-non-significant)
  - [Pre-Period Selection for HonestDiD](#pre-period-selection-for-honestdid)
  - [Uninformative HonestDiD Results](#uninformative-honestdid-results)
- [DRDID: Doubly-Robust DiD with Covariates](#drdid-doubly-robust-did-with-covariates)
- [Full Sensitivity Workflow Template](#full-sensitivity-workflow-template)
  - [SA (fixest) Path](#sa-fixest-path)
  - [CS (did) Path](#cs-did-path)
- [Final Evidence Assessment](#final-evidence-assessment)

Treat this file as the authoritative Step 5 workflow contract; `SKILL.md` should only route here.

## Tool-Aware Path

When `did-mcp` is registered, Step 5 is a few tool calls:

| Goal | Tool | Notes |
|---|---|---|
| Pull `{betahat, sigma, tVec}` from any estimate | `did_extract_event_study` | Returns `sigma_is_diagonal_fallback`, `fallback_reason`, `vcov_source` and `reference_period` (the omitted event time: -1, or -1 - anticipation for CS). CS (influence function; `vcov_source = "influence_function_unit_level"` when a coarser cluster variable was ignored because `bstrap = FALSE`), SA (`sunab_beta_vcv`) and did2s carry a full covariance; BJS and staggered fall back to `diag(se^2)`. HonestDiD results on a diagonal fallback are approximations. The pre-period coefficients of did2s and staggered are not comparable placebo estimates: use a `cs` or `sa` event study for Step 5. |
| Run HonestDiD sensitivity | `did_honest_sensitivity` on an `event_study` handle | Defaults: `method = "relative_magnitudes"`, `target = "overall_att"` and `Mbarvec = c(0, 0.5, 1, 1.5, 2)`, with the breakdown refined by bisection. `"overall_att"` weights the effects at `e >= 0` by the treated units observed at each event time (anticipation periods between the reference period and 0 get weight 0); in a balanced panel this is the estimators' overall ATT, and for Callaway-Sant'Anna it equals `did`'s simple aggregation. It needs the event-time composition `did_estimate` records and otherwise falls back to `"post_average"`, the equally weighted average of the effects at `e >= 0`. `"first_post"` is `e = 0`; a custom `l_vec` is also accepted. `reference_period` defaults to the event study's; pre-periods are `t < reference_period`, post-periods `t > reference_period`. CS event studies estimated with `base_period = "varying"` are refused: re-run with `"universal"`. Returns robust CIs, the original CI, `target_label`, `target_estimate`, `target_se`, `notes`, `significant_original`, `breakdown_M` (largest M̄ whose robust CI excludes zero; 0 when the original CI covers zero) and `breakdown_censored` (every tested M̄ excludes zero, so report "at least"). `method = "smoothness"` uses `smoothness_method` (default `"FLCI"`) and `Mvec` (default `NULL`, HonestDiD's data-driven grid). The event study is trimmed to at most 5 pre and 5 post periods unless `max_pre_periods` / `max_post_periods` are set. |
| Plot the sensitivity | `did_plot` on a `honest_result` handle | Robust CIs against M̄, with the original CI. |
| Doubly-robust single-period DiD | `did_drdid` | Takes a panel (two distinct time values or `time_values: [pre, post]` on a longer panel), optional `xformla_vars` + `est_method` ∈ {dr, ipw, reg, trad, imp}. Returns a standard `estimate` handle with the overall ATT. |

**Warnings to surface**: `did_honest_sensitivity` and `did_power_analysis` warn when sigma is a diagonal fallback. Report the target, the restriction (relative magnitudes or smoothness) and the breakdown value together.

The rest of this guide is the **code-gen fallback** when the MCP is not registered, and the reference for what the tools do internally.

## Coefficient Extraction Cookbook

HonestDiD and pretrends need three objects from your estimator:
- `betahat`: event-study coefficients, excluding the reference period
- `sigma`: their covariance matrix (full, not `diag(se^2)`)
- `tVec`: their relative times

### Time Period Parsing Utility

```r
extract_time_periods <- function(coef_names) {
  patterns <- c(
    ".*::([+-]?[0-9]+)$",                 # fixest sunab via coef(): "year::3" -> 3
    ".*\\)([+-]?[0-9]+)$",                # HonestDiD:::sunab_beta_vcv rownames:
                                          #   "base::factor(sunab_cohorts)-2" -> -2
    "^([+-]?[0-9]+)$",                    # did: "-2" -> -2
    ".*[Tt]ime[^0-9+-]*([+-]?[0-9]+)$"    # generic: "Time_to_treat-3" -> -3
  )
  for (pat in patterns) {
    m <- regmatches(coef_names, regexec(pat, coef_names))
    if (all(lengths(m) > 1)) {
      tVec <- as.numeric(vapply(m, `[[`, character(1), 2))
      if (!any(is.na(tVec))) return(tVec)
    }
  }
  return(NULL)  # No pattern matched -- caller must handle this
}
```

`HonestDiD:::sunab_beta_vcv(sa_model)$cohorts` already holds the relative times for SA, and `bv$beta` is an `(N x 1)` matrix whose names are in `rownames(bv$beta)`.

### From fixest / Sun-Abraham

```r
library(fixest)
library(did)   # mpdta

data(mpdta)
mpdta$g_sa <- ifelse(mpdta$first.treat == 0, Inf, mpdta$first.treat)   # NA rows would be dropped
sa_model <- feols(lemp ~ sunab(g_sa, year) | countyreal + year,
                  data = mpdta, cluster = ~countyreal)

# coef() and vcov() have different dimensions for sunab models
bv      <- HonestDiD:::sunab_beta_vcv(sa_model)
betahat <- as.numeric(bv$beta)
sigma   <- bv$sigma
tVec    <- bv$cohorts            # -4 -3 -2 0 1 2 3
```

`sunab_beta_vcv()` is internal to HonestDiD (`:::`); check that it still exists after upgrading the package.

### From did / Callaway-Sant'Anna

`aggte()` has no covariance matrix (there is no `V.analytical`). Use a universal base period and the influence function (the MCP refuses varying-base CS event studies for Steps 4-5):

```r
library(did)

data(mpdta)
cs_out <- att_gt(yname = "lemp", tname = "year", idname = "countyreal",
                 gname = "first.treat", data = mpdta,
                 control_group = "notyettreated",
                 base_period = "universal",   # coefficients relative to e = -1
                 bstrap = FALSE, cband = FALSE)
es <- aggte(cs_out, type = "dynamic", bstrap = FALSE, cband = FALSE)
stopifnot(cs_out$DIDparams$base_period == "universal")

# Same helper as Step 4. When clustering above the unit, pass
# cluster = cs_out$DIDparams$cluster_vector (Step 3 says when): cluster sums
# over n^2 with did >= 2.5.0 and cluster means over G^2 with older did.
cs_event_vcov <- function(cs_es, cluster = NULL) {
  inf <- cs_es$inf.function$dynamic.inf.func.e   # one row per unit
  n <- nrow(inf)
  if (is.null(cluster)) return(crossprod(inf) / n^2)
  sums <- rowsum(inf, cluster)
  if (utils::packageVersion("did") >= "2.5.0") return(crossprod(sums) / n^2)
  means <- sums / as.vector(rowsum(rep(1, n), cluster))
  crossprod(means) / nrow(means)^2
}

betahat <- es$att.egt
names(betahat) <- es$egt
sigma <- cs_event_vcov(es)
tVec  <- es$egt               # includes the reference period (dropped below)
ref   <- -1 - cs_out$DIDparams$anticipation   # omitted reference period
```

With `base_period = "varying"` the pre-period coefficients are period-to-period changes, not deviations from a common reference period as HonestDiD assumes; HonestDiD's internal `honest_did()` method for `aggte` objects stops with "Use a universal base period for honest_did". The diagonal `diag(es$se^2)` ignores correlations up to 0.73 between the coefficients; on `mpdta` it makes the original CI for the post-period average 32% too narrow ([-0.104, -0.051] instead of [-0.116, -0.039]).

### From Gardner / did2s

**Do not use did2s (or staggered) pre-period coefficients for Steps 4-5.** did2s fits its first stage on the pre-treatment observations of the treated units, so their pre-period residuals are mechanically small and the coefficients are not comparable placebo estimates; staggered's pre-period estimates assume random treatment timing. Use a CS or SA event study for pretrends and HonestDiD; the MCP warns when a did2s or staggered event study reaches Steps 4-5. If you need the matched did2s covariance for the post-period effects, match coefficients by name:

```r
# gardner_es: the did2s event study from Step 3, fitted with did2s_keep_all().
# Match by names, not matrix position.
beta_all <- coef(gardner_es)
nms <- names(beta_all)
keep <- grepl("^rel_time::", nms)
coef_names <- nms[keep]
tVec <- as.integer(sub("^rel_time::", "", coef_names))
V <- vcov(gardner_es)
stopifnot(length(coef_names) > 0L, all(coef_names %in% rownames(V)),
          all(coef_names %in% colnames(V)))
betahat <- as.numeric(beta_all[keep])
sigma <- V[coef_names, coef_names, drop = FALSE]
valid <- is.finite(betahat) & is.finite(diag(sigma)) & diag(sigma) > 0
betahat <- betahat[valid]
tVec <- tVec[valid]
sigma <- sigma[valid, valid, drop = FALSE]
stopifnot(all(is.finite(sigma)))
```

Use the actual relative-time variable's coefficient prefix if it differs from `rel_time`. The MCP wrapper uses `.did2s_rel`. Preserve the off-diagonal entries.

### From didimputation / BJS

`did_imputation()` returns a data.table with standard errors only, so the covariance is a diagonal approximation. Label results based on it as such:

```r
library(didimputation)
bjs_model <- did_imputation(data = mpdta, yname = "lemp",
                            gname = "first.treat", tname = "year",
                            idname = "countyreal",
                            horizon = TRUE, pretrends = TRUE)

betahat <- bjs_model$estimate
names(betahat) <- bjs_model$term
sigma   <- diag(bjs_model$std.error^2)   # diagonal approximation
tVec    <- extract_time_periods(bjs_model$term)
```

### Period Structure Validation

```r
validate_periods <- function(tVec, reference = -1) {
  base_index <- which(tVec == reference)
  if (length(base_index) > 1) stop("Multiple periods equal to the reference period")
  pre_indices  <- which(tVec < reference)
  post_indices <- which(tVec > reference)
  if (length(pre_indices) == 0)
    stop("At least one pre-treatment period (before the reference) required")
  if (length(post_indices) == 0)
    stop("At least one post-treatment period required")
  list(pre = pre_indices, post = post_indices, base = base_index)
}
```

With anticipation, the reference period is `-1 - anticipation`; pass it as `reference`.

### Subsetting for HonestDiD

HonestDiD expects the coefficients **without** the reference period, pre-periods first:

```r
ps <- validate_periods(tVec)
keep <- c(ps$pre, ps$post)

betahat_sub <- betahat[keep]
sigma_sub   <- sigma[keep, keep]

numPrePeriods  <- length(ps$pre)
numPostPeriods <- length(ps$post)
```

---

## HonestDiD: Sensitivity Analysis

### Installation

```r
install.packages("HonestDiD")
```

The solvers come from its imports `CVXR`, `lpSolveAPI` and `Rglpk` (not `ROI`); they install with the package.

### Core Functions

**`createSensitivityResults_relativeMagnitudes(betahat, sigma, numPrePeriods, numPostPeriods, bound = "deviation from parallel trends", method = "C-LF", Mbarvec = NULL, l_vec = basisVector(1, numPostPeriods), gridPoints = 1000, grid.ub = NA, grid.lb = NA, ...)`**

Robust confidence intervals when the change in the post-treatment violation between consecutive periods is at most M̄ times the largest such change before treatment.
- `Mbarvec`: M̄ values. `NULL` gives `seq(0, 2, length.out = 10)`; this guide uses `c(0, 0.5, 1, 1.5, 2)` plus bisection for the breakdown.
- `l_vec`: weights defining the target. **The default is the first post-period effect only**, not an average. See [Choosing the Target](#choosing-the-target).
- `grid.lb`, `grid.ub`: the range searched for the confidence interval. The default is `-20 * sd` to `20 * sd`, where `sd` is the standard error of the target estimate. The warning "CI is open at one of the endpoints; CI length may not be accurate" means the interval reached that range; widen it (see `did-troubleshooting.md`).

**`createSensitivityResults(betahat, sigma, numPrePeriods, numPostPeriods, method = NULL, Mvec = NULL, l_vec = basisVector(1, numPostPeriods), ...)`**

Smoothness restrictions (the slope of the violation changes by at most M per period).
- `method`: `"FLCI"` (the default without shape restrictions), `"Conditional"`, `"C-F"` or `"C-LF"`, capitalized exactly as shown; `"conditional"` errors.
- `Mvec`: leave `NULL` for a data-driven grid. M is in outcome units per period squared, so fixed values like `c(0, 0.01, 0.02)` mean different things for different outcomes.

**`constructOriginalCS(betahat, sigma, numPrePeriods, numPostPeriods, l_vec = basisVector(1, numPostPeriods), alpha = 0.05)`**

The original (non-robust) confidence interval for the same target.

> **Run time.** Each M̄ value solves a grid of linear programs. Measured here: about 2.4 s per value on `mpdta` (3 pre, 4 post periods); about 25-30 s per value on `LWdata_EventStudy` (9 pre, 23 post). Restrict the event study to a pre-specified window (the MCP keeps at most 5 pre and 5 post periods) and subset `betahat`, `sigma` and `tVec` together:
> ```r
> keep_w   <- tVec >= -5 & tVec <= 5 & tVec != -1   # also drop the reference
> betahat_w <- betahat[keep_w]
> sigma_w   <- sigma[keep_w, keep_w, drop = FALSE]
> tVec_w    <- tVec[keep_w]
> ```

### Choosing the Target

HonestDiD reports a confidence interval for one linear combination `l_vec' * beta_post` of the post-period coefficients (all `t > ref`). State which one:

| Target | `l_vec` | When |
|---|---|---|
| Effects at `e >= 0` weighted by treated units (this skill's default; MCP `target = "overall_att"`) | `target_l_vec(post_t, "overall_att", n_treated)` | The overall ATT the estimators report |
| Equally weighted average of the effects at `e >= 0` (MCP `target = "post_average"`) | `target_l_vec(post_t, "post_average")` | Summary of the event window when late event times matter as much as early ones |
| Effect at `e = 0` (MCP `target = "first_post"`) | `target_l_vec(post_t, "first_post")` | Immediate effect |
| Effect at post-period k (HonestDiD's default is k = 1) | `basisVector(k, numPostPeriods)` | A specific horizon |

With anticipation, the post block also holds the anticipation periods between the reference period and 0; they get weight 0, as in the MCP:

```r
# post_t: event times of the post-period coefficients (t > ref), in order
# n_treated: treated units observed at each of them (overall_att only), e.g.
# treated_units_by_event_time() from Step 4
# The default, like did_honest_sensitivity's: overall_att when the treated counts are
# given, post_average otherwise.
target_l_vec <- function(post_t, target = NULL, n_treated = NULL) {
  if (is.null(target)) target <- if (is.null(n_treated)) "post_average" else "overall_att"
  target <- match.arg(target, c("overall_att", "post_average", "first_post"))
  at_or_after <- post_t >= 0
  if (!any(at_or_after)) stop("No post-treatment event time e >= 0.")
  if (target == "first_post") {
    return(as.numeric(seq_along(post_t) == which(at_or_after)[1]))
  }
  if (target == "overall_att") {
    if (length(n_treated) != length(post_t) || any(!is.finite(n_treated[at_or_after])))
      stop("overall_att needs the treated units at every post event time.")
    w <- ifelse(at_or_after, n_treated, 0)
    return(w / sum(w))
  }
  ifelse(at_or_after, 1 / sum(at_or_after), 0)
}
target_l_vec(c(-1, 0, 1, 2))   # no counts, so post_average; anticipation at e = -1: 0, 1/3, 1/3, 1/3
target_l_vec(c(-1, 0, 1, 2), n_treated = c(5, 191, 60, 20))   # overall_att: 0, 0.70, 0.22, 0.07
```

**HonestDiD holds the weights fixed.** The target is `l' * beta` with `l` taken as known, so its standard error is `sqrt(l' V l)`. The estimator's own overall-ATT standard error also reflects uncertainty in the cohort shares that set those weights. When the two differ, the robust intervals inherit the narrower one and the breakdown value may overstate robustness. On `did::mpdta` clustered by state, `did`'s standard error for the simple ATT is 0.0155 analytically and 0.0171 with the bootstrap, while the fixed-weight combination has 0.0096, because 13 treated states pin the cohort shares down loosely. At the county level the two agree (0.0121 and 0.0117). `did_honest_sensitivity` reports `target_se` and adds a note when the estimator's SE exceeds 1.2 times it. Report both standard errors, and treat the breakdown as an upper bound when they differ. The robust intervals also inherit the thin-cluster problem: the tool notes event times in the target that rest on fewer than 10 treated clusters (on `mpdta` by state, e = 1, 2, 3 rest on 4, 1 and 1).

**A window that cuts the target.** When a window leaves out late event times, the overall-ATT target covers the window only. The window can be the HonestDiD one (`max_post_periods` in the MCP) or an event window applied earlier (`max_e` given to `did_estimate` or `did_extract_event_study`; estimates record every post event time their sample observes, so the cut is detected). `did_honest_sensitivity` then labels the target "overall ATT over the window only", adds a note naming the event times left out and how to include them, and skips the standard-error comparison above, since the two no longer describe the same quantity. The power analysis (Step 4) applies no window of its own: it labels a target cut by `max_e` the same way, but with only `max_post_periods` cutting, its implied bias refers to the full overall ATT and the HonestDiD target to a different average.

The choice matters. For SA on `mpdta`, the original CI for the first post-period effect is [-0.043, 0.003] (covers zero), while for the equally weighted post-period average it is [-0.117, -0.038] and for the overall ATT (weights 191, 60, 20, 20) [-0.063, -0.017].

### Complete Example

```r
library(HonestDiD)

# betahat, sigma, tVec from the SA extraction above
ps <- validate_periods(tVec)
keep <- c(ps$pre, ps$post)
beta_sub  <- betahat[keep]
sigma_sub <- sigma[keep, keep]
n_pre  <- length(ps$pre)
n_post <- length(ps$post)
# target: overall ATT, effects at e >= 0 weighted by treated units (Step 4 helper)
n_treated <- treated_units_by_event_time(mpdta, "countyreal", "year", "first.treat", tVec)
l_avg  <- target_l_vec(tVec[ps$post], "overall_att", n_treated[ps$post])

original_ci <- constructOriginalCS(
  betahat = beta_sub, sigma = sigma_sub,
  numPrePeriods = n_pre, numPostPeriods = n_post, l_vec = l_avg)

honest_rm <- createSensitivityResults_relativeMagnitudes(
  betahat = beta_sub, sigma = sigma_sub,
  numPrePeriods = n_pre, numPostPeriods = n_post,
  l_vec = l_avg, Mbarvec = c(0, 0.5, 1, 1.5, 2))
print(honest_rm)
# SA on mpdta (county SEs): original [-0.063, -0.017]; Mbar = 0.5 [-0.086, 0.008];
# Mbar = 1 [-0.119, 0.042]

createSensitivityPlot_relativeMagnitudes(
  robustResults = honest_rm, originalResults = original_ci)
```

### Finding the Breakdown Value

The breakdown value is the **largest** M̄ whose robust confidence interval still excludes zero. It is 0 when the original interval already covers zero. When every tested M̄ excludes zero, the breakdown is "at least" the largest tested value (censored). As in the MCP, test a coarse grid, then bisect between the last excluding and the first covering grid value:

```r
ci_excludes_zero <- function(lb, ub) {
  is.finite(lb) & is.finite(ub) & (lb > 0 | ub < 0)
}

# Walk the grid upward and stop at the first robust CI that covers zero, so a
# numerically non-monotone grid cannot overstate the breakdown
find_breakdown_M <- function(robust, original, m_col = "Mbar") {
  if (!ci_excludes_zero(original$lb, original$ub)) {
    return(list(breakdown = 0, censored = FALSE, lo = NA, hi = NA))
  }
  robust <- robust[order(robust[[m_col]]), ]
  m <- robust[[m_col]]
  first_cover <- which(!ci_excludes_zero(robust$lb, robust$ub))[1]
  if (is.na(first_cover)) {
    return(list(breakdown = max(m), censored = TRUE, lo = NA, hi = NA))
  }
  lo <- if (first_cover > 1) m[first_cover - 1] else NA
  list(breakdown = if (is.na(lo)) 0 else lo, censored = FALSE,
       lo = lo, hi = m[first_cover])
}

# Bisection between an excluding (lo) and a covering (hi) value;
# run_one(m) returns the robust CI at a single M-bar
refine_breakdown <- function(run_one, lo, hi, steps = 6) {
  for (k in seq_len(steps)) {
    mid <- (lo + hi) / 2
    ci <- run_one(mid)
    if (ci_excludes_zero(ci$lb, ci$ub)) lo <- mid else hi <- mid
  }
  lo
}

# Original CI, robust grid and refined breakdown for one target
honest_rm_breakdown <- function(betahat, sigma, numPrePeriods, numPostPeriods,
                                l_vec, Mbarvec = c(0, 0.5, 1, 1.5, 2)) {
  args <- list(betahat = betahat, sigma = sigma, numPrePeriods = numPrePeriods,
               numPostPeriods = numPostPeriods, l_vec = l_vec)
  run_one <- function(m) do.call(createSensitivityResults_relativeMagnitudes,
                                 c(args, list(Mbarvec = m)))
  original <- do.call(constructOriginalCS, args)
  robust <- run_one(Mbarvec)
  bd <- find_breakdown_M(robust, original)
  if (!bd$censored && is.finite(bd$lo) && is.finite(bd$hi)) {
    bd$breakdown <- refine_breakdown(run_one, bd$lo, bd$hi)
  }
  list(original = original, robust = robust,
       breakdown = bd$breakdown, censored = bd$censored)
}

sens <- honest_rm_breakdown(beta_sub, sigma_sub, n_pre, n_post, l_vec = l_avg)
cat(sprintf("Breakdown Mbar: %s%.2f\n",
            if (sens$censored) "at least " else "", sens$breakdown))
# SA on mpdta: 0.37 (the grid alone gives 0: Mbar = 0 excludes zero, 0.5 does not)
```

Each bisection step is one more HonestDiD call (about 2.4 s on `mpdta`).

### Breakdown Interpretation

| Breakdown M̄ | Interpretation |
|-------------|----------------|
| 0 (original CI covers zero) | Not significant even under exact parallel trends; sensitivity analysis cannot make it significant |
| Between 0 and 1 | Significance survives only if post-treatment violations change less than the largest pre-treatment change |
| 1 to 2 | Survives violations as large as the largest pre-treatment change, up to twice as large |
| At least 2 (censored at the grid maximum) | Survives violations more than twice the largest pre-treatment change; extend the grid to locate the breakdown |

M̄ is relative to the pre-treatment estimates, so a breakdown of 0.5 is reassuring when pre-treatment changes are large in economic terms and worrying when they are tiny. Report the breakdown with the robust CIs, the target and the restriction.

### Smoothness Restrictions

```r
honest_sd <- createSensitivityResults(
  betahat = beta_sub, sigma = sigma_sub,
  numPrePeriods = n_pre, numPostPeriods = n_post,
  l_vec = l_avg, Mvec = NULL, method = "FLCI")
print(honest_sd)   # 10 data-driven M values starting at 0
```

### When the Baseline Effect Is Non-Significant

If the original CI covers zero, the effect is not significant even under exact parallel trends:

- **Breakdown value is 0** by definition.
- **HonestDiD cannot rescue an insignificant finding**: robust intervals are wider than the original.
- **What to report**: the original CI, and whether it rules out effects of a size that matters (see the null branch of the [Final Evidence Assessment](#final-evidence-assessment)).

```r
detect_insignificant_baseline <- function(betahat_sub, sigma_sub, numPrePeriods,
                                          numPostPeriods, l_vec) {
  original <- constructOriginalCS(
    betahat = betahat_sub, sigma = sigma_sub,
    numPrePeriods = numPrePeriods, numPostPeriods = numPostPeriods,
    l_vec = l_vec)
  covers_zero <- !ci_excludes_zero(original$lb, original$ub)
  if (covers_zero) {
    cat(sprintf("Original CI [%.4f, %.4f] covers zero: breakdown = 0.\n",
                original$lb, original$ub))
    cat("Judge the null by the CI width, not by HonestDiD.\n")
  }
  invisible(list(covers_zero = covers_zero, original_ci = original))
}

# The first post-period effect for SA on mpdta is not significant:
detect_insignificant_baseline(beta_sub, sigma_sub, n_pre, n_post,
                              l_vec = target_l_vec(tVec[ps$post], "first_post"))
```

### Pre-Period Selection for HonestDiD

Relative magnitudes scale the bound by the **largest pre-treatment change**. Noisy long leads that rest on few cohorts (see "Compositional Effects in CS Dynamic Aggregation" in `did-step-3-estimation.md`) raise that baseline and widen the robust intervals.

Fix the pre-period window before running the analysis, and report the full window alongside any shorter one. Do not choose the window that gives the largest breakdown.

```r
ps       <- validate_periods(tVec)
pre_all  <- ps$pre
pre_near <- pre_all[tVec[pre_all] >= -3]     # pre-specified shorter window
n_treated <- treated_units_by_event_time(mpdta, "countyreal", "year", "first.treat", tVec)
l_avg    <- target_l_vec(tVec[ps$post], "overall_att", n_treated[ps$post])

sens_window <- function(pre) {
  idx <- c(pre, ps$post)
  honest_rm_breakdown(betahat[idx], sigma[idx, idx],
                      numPrePeriods = length(pre),
                      numPostPeriods = length(ps$post), l_vec = l_avg)
}
bd_all  <- sens_window(pre_all)
bd_near <- sens_window(pre_near)
cat(sprintf("Breakdown (all pre-periods):      %.2f\n", bd_all$breakdown))
cat(sprintf("Breakdown (pre-specified window): %.2f\n", bd_near$breakdown))
# SA on mpdta: 0.37 (e = -4..-2) and 0.38 (e = -3, -2)
```

**Reporting guidance:**
- Report both breakdown values when they differ, with the number of cohorts behind the long leads.
- A shorter window removes information about violations; it is a robustness check, not a replacement.
- If both are below 1, the result is fragile regardless of the window.
- For the "CI is open at one of the endpoints" warning, see `did-troubleshooting.md`.

### Uninformative HonestDiD Results

Sometimes robust intervals are very wide even at small M̄.

**Symptoms:**
- Robust CIs span large negative to large positive values at M̄ = 0.5
- Breakdown below 0.5 despite small pre-treatment coefficients
- CI width grows sharply between consecutive M̄ values

**Causes:**
1. **Noisy pre-periods**: a large pre-treatment change sets a high baseline.
2. **Underpowered analysis**: noisy outcomes make both original and robust CIs wide.
3. **Pre-periods that rest on few cohorts** (see "Compositional Effects" in Step 3).

**What to do:**
1. Report the pre-specified full-window and shorter-window results.
2. Check baseline significance with `detect_insignificant_baseline()`.
3. Check the power context with `assess_power_context()` (Step 4).
4. State that the sensitivity analysis is uninformative and why; use `final_evidence_assessment()` below.

---

## DRDID: Doubly-Robust DiD with Covariates

> **Prerequisites**: complete the selection assessment and overlap checks in `references/did-step-3-estimation.md` ("Iterative Parallel Trends Workflow", Steps A-C).

### Installation

```r
install.packages("DRDID")
```

### When to Use

- Unconditional parallel trends is implausible but parallel trends conditional on covariates is credible
- A 2x2 design (two periods, two groups) with covariates
- Double robustness: consistent if either the outcome model or the propensity score model is correct

### Core Functions

**`drdid(yname, tname, idname, dname, xformla = NULL, data, panel = TRUE, estMethod = "imp", weightsname = NULL, boot = FALSE, nboot = 999, inffunc = FALSE)`**
- `dname`: 0/1 treatment-group indicator
- `idname`: required even with `panel = FALSE` (the call errors without it)
- `panel`: `TRUE` for panel data, `FALSE` for repeated cross-sections

**`ipwdid()`** -- inverse probability weighting DiD; **`ordid()`** -- outcome regression DiD

### Complete Example

`nsw_long` stacks the NSW experiment (`sample == 1`, with `treated` = 0/1) and two non-experimental comparison groups (`sample == 2` CPS, `sample == 3` PSID); `experimental` is 1 for every NSW unit. Running `dname = "experimental"` on the whole data set would put NSW treated and NSW control units in one "treated" group (ATT -428, meaningless). Use the package's evaluation sample instead: NSW **control** units against CPS units. The NSW controls received no training, so the true effect is 0 and the estimate measures the estimator's remaining selection bias.

```r
library(DRDID)

data(nsw_long)
eval_lalonde_cps <- subset(nsw_long, nsw_long$treated == 0 | nsw_long$sample == 2)
xf <- ~ age + educ + black + married + nodegree + hisp + re74

dr_panel <- drdid(yname = "re", tname = "year", idname = "id",
                  dname = "experimental", xformla = xf,
                  data = eval_lalonde_cps, panel = TRUE)
summary(dr_panel)   # ATT -901 (SE 394): bias, since the true effect is 0

# Repeated cross-sections: DRDID's simulated example
data(sim_rc)
dr_rc <- drdid(yname = "y", tname = "post", idname = "id", dname = "d",
               xformla = ~ x1 + x2 + x3 + x4, data = sim_rc, panel = FALSE)
summary(dr_rc)      # ATT -0.209 (SE 0.200)
```

### Extracting Results for Downstream Use

```r
att <- dr_panel$ATT
se  <- dr_panel$se
ci  <- c(dr_panel$lci, dr_panel$uci)
p_value <- 2 * pnorm(-abs(att / se))

cat(sprintf("ATT: %.1f (SE: %.1f)\n", att, se))
cat(sprintf("95%% CI: [%.1f, %.1f]\n", ci[1], ci[2]))
cat(sprintf("p-value: %.4f\n", p_value))
```

### Comparing Estimators

```r
dr  <- drdid(yname = "re", tname = "year", idname = "id", dname = "experimental",
             xformla = xf, data = eval_lalonde_cps, panel = TRUE)
ipw <- ipwdid(yname = "re", tname = "year", idname = "id", dname = "experimental",
              xformla = xf, data = eval_lalonde_cps, panel = TRUE)
orr <- ordid(yname = "re", tname = "year", idname = "id", dname = "experimental",
             xformla = xf, data = eval_lalonde_cps, panel = TRUE)

cat(sprintf("Doubly Robust ATT:      %.1f\n", dr$ATT))    # -901.3
cat(sprintf("IPW ATT:                %.1f\n", ipw$ATT))   # -1021.6
cat(sprintf("Outcome Regression ATT: %.1f\n", orr$ATT))   # -1300.6
```

All three are biased in this exercise; the doubly robust estimate is closest to the true 0.

---

## Full Sensitivity Workflow Template

Two complete templates on `mpdta`: SA and CS. Both use `assess_power_context()` and `joint_pretrends_test()` from Step 4 and `validate_periods()`, `target_l_vec()` and `honest_rm_breakdown()` from above.

### SA (fixest) Path

```r
library(fixest)
library(pretrends)
library(HonestDiD)
library(did)   # mpdta

data(mpdta)

# === 1. Estimate the event study ===
mpdta$g_sa <- ifelse(mpdta$first.treat == 0, Inf, mpdta$first.treat)
sa_model <- feols(lemp ~ sunab(g_sa, year) | countyreal + year,
                  data = mpdta, cluster = ~countyreal)
bv      <- HonestDiD:::sunab_beta_vcv(sa_model)
betahat <- as.numeric(bv$beta)
sigma   <- bv$sigma
tVec    <- bv$cohorts

# === 2. Pre-test and power (Step 4) ===
pre <- which(tVec < 0)
pretest <- joint_pretrends_test(betahat[pre], sigma[pre, pre])
slope_50 <- slope_for_power(sigma = sigma, targetPower = 0.50,
                            tVec = tVec, referencePeriod = -1)
n_treated <- treated_units_by_event_time(mpdta, "countyreal", "year", "first.treat", tVec)
power_ctx <- assess_power_context(slope_50, betahat, tVec, n_treated = n_treated)

# === 3. HonestDiD on the overall ATT ===
ps  <- validate_periods(tVec)
idx <- c(ps$pre, ps$post)
n_post <- length(ps$post)
sens <- honest_rm_breakdown(betahat[idx], sigma[idx, idx],
                            numPrePeriods = length(ps$pre),
                            numPostPeriods = n_post,
                            l_vec = target_l_vec(tVec[ps$post], "overall_att",
                                                 n_treated[ps$post]))

# === 4. Report ===
cat(sprintf("Target: overall ATT, effects at e = %s weighted by %s treated units\n",
            paste(tVec[ps$post], collapse = ", "),
            paste(n_treated[ps$post], collapse = ", ")))
cat(sprintf("Original CI: [%.3f, %.3f]\n", sens$original$lb, sens$original$ub))
cat(sprintf("Breakdown Mbar: %s%.2f\n",
            if (sens$censored) "at least " else "", sens$breakdown))
# SA on mpdta (county SEs): original CI [-0.063, -0.017], breakdown 0.37
```

### CS (did) Path

```r
library(did)
library(pretrends)
library(HonestDiD)

data(mpdta)

# === 1. Estimate the event study (universal base) ===
cs_out <- att_gt(yname = "lemp", tname = "year", idname = "countyreal",
                 gname = "first.treat", data = mpdta,
                 control_group = "notyettreated", base_period = "universal",
                 bstrap = FALSE, cband = FALSE)
cs_es <- aggte(cs_out, type = "dynamic", bstrap = FALSE, cband = FALSE)

# === 2. Coefficients and full covariance; drop the reference period ===
stopifnot(cs_out$DIDparams$base_period == "universal")
ref     <- -1 - cs_out$DIDparams$anticipation
V       <- cs_event_vcov(cs_es)
keep_es <- cs_es$egt != ref
betahat <- cs_es$att.egt[keep_es]
tVec    <- cs_es$egt[keep_es]
sigma   <- V[keep_es, keep_es]

# === 3. Pre-test and power (Step 4) ===
pre <- which(tVec < ref)
pretest <- joint_pretrends_test(betahat[pre], sigma[pre, pre])
slope_50 <- slope_for_power(sigma = sigma, targetPower = 0.50,
                            tVec = tVec, referencePeriod = ref)
n_treated <- treated_units_by_event_time(mpdta, "countyreal", "year", "first.treat", tVec)
power_ctx <- assess_power_context(slope_50, betahat, tVec, referencePeriod = ref,
                                  n_treated = n_treated)

# === 4. HonestDiD on the overall ATT ===
ps  <- validate_periods(tVec, reference = ref)
idx <- c(ps$pre, ps$post)
n_post <- length(ps$post)
sens <- honest_rm_breakdown(betahat[idx], sigma[idx, idx],
                            numPrePeriods = length(ps$pre),
                            numPostPeriods = n_post,
                            l_vec = target_l_vec(tVec[ps$post], "overall_att",
                                                 n_treated[ps$post]))
createSensitivityPlot_relativeMagnitudes(
  robustResults = sens$robust, originalResults = sens$original)

# === 5. Report ===
overall_att <- aggte(cs_out, type = "simple", bstrap = FALSE, cband = FALSE)
cat(sprintf("Overall ATT: %.4f (SE: %.4f)\n",
            overall_att$overall.att, overall_att$overall.se))
cat(sprintf("Overall-ATT target: original CI [%.3f, %.3f]\n",
            sens$original$lb, sens$original$ub))
cat(sprintf("Breakdown Mbar: %s%.2f\n",
            if (sens$censored) "at least " else "", sens$breakdown))
# CS on mpdta (county SEs): overall ATT -0.0398 (SE 0.0121), equal to the fixed-weight
# target estimate; original CI [-0.063, -0.017]; breakdown 0.36
```

---

## Final Evidence Assessment

After Steps 3-5, combine the diagnostics into one verdict. A significant effect is judged by robustness, pre-test, power and estimator agreement, in that order. A non-significant effect is judged by its confidence interval: it is evidence of a null only if the interval excludes every effect large enough to matter (`null_margin`, in outcome units, chosen before seeing the results).

```r
final_evidence_assessment <- function(att, att_se, bias_ratio, pretest_pval,
                                      breakdown_m, estimators_agree,
                                      null_margin = NA_real_) {
  ci <- att + c(-1, 1) * qnorm(0.975) * att_se
  att_sig      <- ci[1] > 0 || ci[2] < 0
  powered      <- is.finite(bias_ratio) && bias_ratio < 1
  pretest_pass <- is.na(pretest_pval) || pretest_pval > 0.05
  robust       <- is.finite(breakdown_m) && breakdown_m >= 1
  equivalent   <- is.finite(null_margin) && ci[1] > -null_margin && ci[2] < null_margin

  verdict <- if (att_sig) {
    if (!pretest_pass || !robust) "FRAGILE"
    else if (!powered) "SUGGESTIVE"
    else if (!estimators_agree) "MIXED"
    else "STRONG EVIDENCE"
  } else if (!is.finite(null_margin)) {
    "INCONCLUSIVE"
  } else if (!equivalent) {
    "UNINFORMATIVE"
  } else if (pretest_pass) {
    "EVIDENCE OF NULL"
  } else {
    "INCONCLUSIVE"
  }

  cat(sprintf("ATT %.4f, 95%% CI [%.4f, %.4f]: %s\n", att, ci[1], ci[2],
              if (att_sig) "significant" else "not significant"))
  cat(sprintf("Bias ratio %.2f (%s); pre-test p = %s; breakdown Mbar %.2f (%s); estimators agree: %s\n",
              bias_ratio, if (powered) "powered" else "underpowered",
              if (is.na(pretest_pval)) "NA" else sprintf("%.3f", pretest_pval),
              breakdown_m, if (robust) "robust" else "fragile",
              if (estimators_agree) "yes" else "no"))
  cat(sprintf("VERDICT: %s\n", verdict))
  invisible(list(verdict = verdict, att_sig = att_sig, powered = powered,
                 pretest_pass = pretest_pass, robust = robust,
                 equivalent = equivalent))
}
```

`breakdown_m` is the breakdown value from [Finding the Breakdown Value](#finding-the-breakdown-value) (0 when the original CI covers zero); a censored "at least" value counts at its lower bound. Pass `att` and `att_se` from the same target as `breakdown_m`; when the estimator's own standard error exceeds the fixed-weight `target_se` (see [Choosing the Target](#choosing-the-target)), use the larger one for `att_se`, and carry any thin-cluster note on the target into the write-up next to the verdict.

**Verdict Interpretation:**

| Verdict | Meaning | Recommended Action |
|---------|---------|-------------------|
| STRONG EVIDENCE | Significant, pre-test passes, breakdown ≥ 1, well powered, estimators agree | Report with the sensitivity analysis |
| MIXED | As above, but estimators disagree | Report all estimates; discuss the estimands |
| SUGGESTIVE | Significant and robust, but the pre-test cannot detect violations comparable to the effect | Report with prominent caveats about power |
| FRAGILE | Significant, but the pre-test fails or the breakdown is below 1 | Report with strong caveats; discuss identification |
| EVIDENCE OF NULL | Not significant; CI within ±`null_margin`; pre-test passes | Report as an informative null |
| UNINFORMATIVE | Not significant; CI includes effects larger than `null_margin` | The data cannot distinguish no effect from a meaningful one |
| INCONCLUSIVE | Not significant with no margin given, or within the margin but the pre-test fails | State what would be needed to conclude |

**State the verdict as conditions.** Put the label beside the statements it rests on. For
`mpdta` clustered by state (verdict FRAGILE, because the breakdown is below 1):

- The overall ATT is −0.040, 95% CI [−0.073, −0.006] (`did`'s multiplier bootstrap), from
  29 state clusters, 13 of them treated.
- If post-treatment changes in the violation of parallel trends stay below 0.39 times the
  largest pre-treatment change, the 95% interval for the overall ATT excludes zero. This
  bound is optimistic: HonestDiD's fixed-weight standard error is 0.0096, against 0.0171
  from `did`'s bootstrap.
- A linear pre-trend that the pre-test misses half the time would, if it continued, bias the
  overall ATT by 0.035, 89% of the estimate.
- The result assumes parallel trends, no anticipation, and that clustering by state captures
  the dependence. A passed pre-test does not validate identification; it may lack power.

**Usage example** (after the CS template above):
```r
final_evidence_assessment(
  att = overall_att$overall.att,
  att_se = overall_att$overall.se,
  bias_ratio = power_ctx$bias_ratio,
  pretest_pval = pretest$p_value,
  breakdown_m = sens$breakdown,
  estimators_agree = TRUE,     # e.g. cv < 0.2 in Step 3's comparison
  null_margin = 0.02)          # smallest effect that would matter, in outcome units (0.02 in logs, about 2%)
# mpdta: significant, powered (0.53), pre-test passes (0.13), but the
# breakdown is below 1 -> FRAGILE
```
