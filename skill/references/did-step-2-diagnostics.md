# Step 2: Diagnose TWFE Problems (bacondecomp + TwoWayFEWeights)

## Contents
- [Tool-Aware Path](#tool-aware-path)
- [bacondecomp: Goodman-Bacon Decomposition](#bacondecomp-goodman-bacon-decomposition)
- [TwoWayFEWeights: de Chaisemartin-D'Haultfoeuille Weights](#twowayfeweights-de-chaisemartin-dhaultfoeuille-weights)
- [Severity Thresholds](#severity-thresholds)
- [Combined Diagnostic Function](#combined-diagnostic-function)
- [Treatment Monotonicity Validation](#treatment-monotonicity-validation)
- [Fallback When Panel Cannot Be Balanced](#fallback-when-panel-cannot-be-balanced)
- [When Diagnostics Are Not Needed](#when-diagnostics-are-not-needed)
- [Scalability: Large Panels](#scalability-large-panels)

Two complementary diagnostics for TWFE regression under staggered adoption.
This file is the authoritative Step 2 contract and holds the only severity
table; other guides link here. `SKILL.md` only routes here.

## Tool-Aware Path

When `did-mcp` is registered, call `did_diagnose_twfe` instead of running the
R recipes below. It runs the Goodman-Bacon decomposition (bacondecomp) and the
de Chaisemartin-D'Haultfoeuille weights (TwoWayFEWeights), bands each measure
with the [severity table](#severity-thresholds) and reports an overall
recommendation.

- **Tool**: `did_diagnose_twfe`
- **Inputs**: `panel_id` (required); optional `outcome_var`, `treat_var` (a
  "currently treated" indicator; otherwise the tool builds
  `1{t >= gname & gname > 0}`), `run_bacon`, `run_weights`, `weights_type`
  (`feTR` default; `feS`, `fdTR`, `fdS`).
- **Output**: a `twfe_diagnostic_N` handle and a payload with
  - `bacon.forbidden_weight_pct` (weight on "Later vs Earlier Treated" plus
    "Later vs Always Treated"), its band, the `by_type` breakdown and the
    overall estimate;
  - `weights.negative_weight_sum`, `negative_cell_share_pct` and
    `sensitivity_ratio`, banded, with `severity` the worst of the three, plus
    cell counts, the TWFE coefficient and `sensibility`
    (`negative_weight_pct` is kept for compatibility and is not banded);
  - `overall_severity` (worst of Bacon and weights) and a `recommendation`.
- **Graceful degradation**: Bacon is skipped with a warning on unbalanced
  panels (`bacon()` stops with "Unbalanced Panel") and on panels with more
  than 1,000 units. The weights severity alone then sets the result.

When the tool isn't registered, use the recipes below.

## bacondecomp: Goodman-Bacon Decomposition

### What It Does

Writes the TWFE coefficient as a weighted average of all 2x2 DiD estimates
between timing groups. The weighted sum reproduces the TWFE coefficient
exactly. Comparisons that use already-treated units as controls are
"forbidden": with effects that change over time, they subtract part of the
effect.

### Key Function

**`bacon(formula, data, id_var, time_var, quietly = FALSE)`**
- `formula`: `outcome ~ treatment`, where treatment is the 0/1 "currently
  treated" indicator, not the timing variable.
- Requires a balanced panel with no missing values; otherwise it stops with
  "Unbalanced Panel" or "NA observations".
- Returns a data frame with `treated`, `untreated`, `estimate`, `weight` and
  `type` per comparison, and prints a summary by type unless `quietly = TRUE`.
  There is no `bacon_summary()` function.

### Complete Working Example

```r
library(bacondecomp)
library(did)      # for mpdta
library(fixest)

data(mpdta)
# mpdta's own `treat` column is an ever-treated flag. Build the
# currently-treated indicator that TWFE and bacon() need.
mpdta$D <- as.integer(mpdta$first.treat > 0 & mpdta$year >= mpdta$first.treat)

bacon_out <- bacon(lemp ~ D, data = mpdta,
                   id_var = "countyreal", time_var = "year")
#                       type  weight  avg_est
# 1 Earlier vs Later Treated 0.08330 -0.01978
# 2 Later vs Earlier Treated 0.05392  0.00460
# 3     Treated vs Untreated 0.86277 -0.04074

# The weighted sum equals the TWFE coefficient (-0.0365)
sum(bacon_out$weight * bacon_out$estimate)
coef(feols(lemp ~ D | countyreal + year, data = mpdta))
```

### Interpretation Guide

bacondecomp labels four comparison types:

| Type | Treated group | Control group | Problematic? |
|------|---------------|---------------|--------------|
| Treated vs Untreated | A timing group | Never-treated units | No |
| Earlier vs Later Treated | Earlier cohort | Later cohort, before it is treated | No |
| Later vs Earlier Treated | Later cohort | Earlier cohort, after it is treated | Yes (forbidden) |
| Later vs Always Treated | A timing group | Units treated before the sample starts | Yes (forbidden) |

"Later vs Always Treated" appears only when always-treated units are still in
the panel. Step 1 drops them; see
[Check 5](did-step-1-treatment-structure.md#check-5-already-treated-units).

The key diagnostic is the total weight on the two forbidden types:

```r
forbidden_types <- c("Later vs Earlier Treated", "Later vs Always Treated")
forbidden_pct <- 100 * sum(bacon_out$weight[bacon_out$type %in% forbidden_types])
cat(sprintf("Forbidden comparison weight: %.1f%%\n", forbidden_pct))
# Forbidden comparison weight: 5.4%   (mpdta)
```

### Data Preparation Notes

- Use the 0/1 currently-treated indicator, equal to 1 in every
  post-treatment period of a treated unit.
- Balance the panel first or use TwoWayFEWeights alone (see the
  [fallback](#fallback-when-panel-cannot-be-balanced)).
- `id_var` and `time_var` must uniquely identify observations.

---

## TwoWayFEWeights: de Chaisemartin-D'Haultfoeuille Weights

### What It Does

Estimates the weight that the TWFE coefficient puts on the treatment effect
of each treated cell. The weights sum to one; cells with negative weights
enter with the wrong sign. It also reports `sensibility` (σ_fe): the
smallest standard deviation of the cell effects that is compatible with the
TWFE coefficient and an ATT of zero. A small σ_fe relative to |β| means
modest heterogeneity could make the TWFE coefficient and the ATT differ in
sign.

### Key Function

**`twowayfeweights(data, Y, G, T, D, type, D0 = NULL, summary_measures = FALSE, controls = NULL, ...)`**
- `G`: group identifier; must be numeric. Convert character IDs with
  `as.integer(as.factor(id))`.
- `type`:
  - `"feTR"` (default): fixed-effects regression, common trends only.
  - `"feS"`: fixed-effects regression, common trends plus effects that do not
    change over time within a group.
  - `"fdTR"`: first-difference regression, common trends only. `Y` and `D`
    must be first differences and `D0` the treatment level.
  - `"fdS"`: first-difference regression with stable effects. `Y` and `D`
    must be first differences.
- `controls`: group-by-period controls.
- Works on unbalanced panels.
- Result fields: `beta`, `nr_plus`, `nr_minus`, `sum_plus`, `sum_minus`,
  `sensibility` (σ_fe), `sensibility2` (heterogeneity needed for every cell
  effect to have the opposite sign of β).

### Complete Working Example

```r
library(TwoWayFEWeights)
library(did)

data(mpdta)
mpdta$D <- as.integer(mpdta$first.treat > 0 & mpdta$year >= mpdta$first.treat)

wt <- twowayfeweights(mpdta, Y = "lemp", G = "countyreal", T = "year",
                      D = "D", type = "feTR", summary_measures = TRUE)
print(wt)

n_cells <- wt$nr_plus + wt$nr_minus
cat(sprintf("TWFE beta: %.4f\n", wt$beta))
cat(sprintf("Sum of negative weights: %.4f\n", wt$sum_minus))
cat(sprintf("Cells with negative weight: %d of %d (%.1f%%)\n",
            wt$nr_minus, n_cells, 100 * wt$nr_minus / n_cells))
cat(sprintf("sigma_fe / |beta|: %.2f\n", wt$sensibility / abs(wt$beta)))
# mpdta: beta -0.0365; negative weights sum to -0.0109;
# 20 of 291 cells (6.9%) negative; sigma_fe / |beta| = 2.26
```

Do not summarize the weights as `|sum_minus| / (sum_plus + |sum_minus|)`.
Because all weights sum to one, `sum_plus = 1 + |sum_minus|`, so that share
is always below 50% and cannot reach a SEVERE band. Use the three measures in
the [severity table](#severity-thresholds).

### Fixed-Effects vs. First-Difference Regressions

The `fd` types describe the regression of ΔY on ΔD with period fixed effects,
so they need differenced variables:

```r
df <- mpdta[order(mpdta$countyreal, mpdta$year), ]
lag_in_unit <- function(x, id) ave(x, id, FUN = function(v) c(NA, head(v, -1)))
df$d_lemp <- df$lemp - lag_in_unit(df$lemp, df$countyreal)
df$d_D    <- df$D    - lag_in_unit(df$D,    df$countyreal)

fe_tr <- twowayfeweights(df, "lemp",   "countyreal", "year", "D",   type = "feTR")
fe_s  <- twowayfeweights(df, "lemp",   "countyreal", "year", "D",   type = "feS")
fd_tr <- twowayfeweights(df, "d_lemp", "countyreal", "year", "d_D", type = "fdTR",
                         D0 = "D")
fd_s  <- twowayfeweights(df, "d_lemp", "countyreal", "year", "d_D", type = "fdS")
# fd_tr$beta (-0.0159) equals coef(feols(d_lemp ~ d_D | year, data = df))
```

Choose the type that matches the regression you would report. Passing levels
to an `fd` type either errors (`fdTR` without `D0`) or describes a regression
nobody ran.

---

## Severity Thresholds

This is the single severity table for the skill; the MCP tool uses the same
bands.

| Measure | Computed as | MINIMAL | MILD | MODERATE | SEVERE |
|---------|-------------|---------|------|----------|--------|
| Bacon forbidden weight (%) | Weight on "Later vs Earlier Treated" + "Later vs Always Treated" | ≤ 10 | 10-25 | 25-50 | > 50 |
| Negative weight sum | `abs(wt$sum_minus)` | ≤ 0.01 | 0.01-0.05 | 0.05-0.15 | > 0.15 |
| Negative cell share (%) | `100 * nr_minus / (nr_plus + nr_minus)` | ≤ 10 | 10-25 | 25-50 | > 50 |
| Sensitivity ratio | `sensibility / abs(beta)` | ≥ 2 | 1-2 | 0.5-1 | < 0.5 |

- The weights severity is the worst of its three rows; the overall severity
  is the worst of Bacon and weights.
- The negative weight sum matters because
  TWFE = (1 + |s−|) × (mean effect in positive cells) − |s−| × (mean effect
  in negative cells). At 0.15, TWFE can change sign if the negative cells'
  effects are about seven times the others'. The bands are heuristics.
- A sensitivity ratio below 1 means heterogeneity smaller than |β| itself is
  enough to make the ATT zero.
- On `mpdta`: Bacon 5.4% (MINIMAL), weight sum 0.011 (MILD), cell share 6.9%
  (MINIMAL), ratio 2.26 (MINIMAL), so the overall severity is MILD.

| Overall severity | Action |
|------------------|--------|
| SEVERE | Abandon TWFE; use heterogeneity-robust estimators (CS, SA, BJS, Gardner). |
| MODERATE | Strongly prefer robust estimators; report TWFE only next to a robust estimate. |
| MILD | Report TWFE alongside at least one robust estimator. |
| MINIMAL | TWFE is likely acceptable; still run one robust estimator for documentation. |

## Combined Diagnostic Function

```r
SEVERITY_LEVELS <- c("MINIMAL", "MILD", "MODERATE", "SEVERE")
FORBIDDEN_TYPES <- c("Later vs Earlier Treated", "Later vs Always Treated")

# Higher is worse: bands are the lower limits of MILD, MODERATE, SEVERE
band_above <- function(x, limits) {
  if (!is.finite(x)) return(NA_character_)
  SEVERITY_LEVELS[1 + sum(x > limits)]
}
# Lower is worse: limits are the upper limits of SEVERE, MODERATE, MILD
band_below <- function(x, limits) {
  if (!is.finite(x)) return(NA_character_)
  SEVERITY_LEVELS[1 + sum(x < limits)]
}
worst_band <- function(bands) {
  bands <- bands[!is.na(bands)]
  if (length(bands) == 0) return(NA_character_)
  SEVERITY_LEVELS[max(match(bands, SEVERITY_LEVELS))]
}

bacon_severity <- function(data, outcome, unit, time, treatment) {
  fml <- as.formula(paste(outcome, "~", treatment))
  out <- tryCatch(
    bacondecomp::bacon(fml, data = data, id_var = unit, time_var = time,
                       quietly = TRUE),
    error = function(e) {
      message("Bacon skipped: ", conditionMessage(e))
      NULL
    })
  if (is.null(out)) return(list(forbidden_pct = NA_real_, band = NA_character_))
  pct <- 100 * sum(out$weight[out$type %in% FORBIDDEN_TYPES])
  list(forbidden_pct = pct, band = band_above(pct, c(10, 25, 50)))
}

weights_severity <- function(data, outcome, unit, time, treatment) {
  wt <- TwoWayFEWeights::twowayfeweights(
    data, Y = outcome, G = unit, T = time, D = treatment, type = "feTR")
  neg_sum <- abs(wt$sum_minus)
  cell_pct <- 100 * wt$nr_minus / (wt$nr_plus + wt$nr_minus)
  ratio <- if (wt$beta != 0) wt$sensibility / abs(wt$beta) else NA_real_
  bands <- c(band_above(neg_sum, c(0.01, 0.05, 0.15)),
             band_above(cell_pct, c(10, 25, 50)),
             band_below(ratio, c(0.5, 1, 2)))
  list(neg_sum = neg_sum, cell_pct = cell_pct, ratio = ratio,
       beta = wt$beta, band = worst_band(bands))
}

diagnose_twfe <- function(data, outcome, unit, time, treatment) {
  bac <- bacon_severity(data, outcome, unit, time, treatment)
  wts <- weights_severity(data, outcome, unit, time, treatment)
  overall <- worst_band(c(bac$band, wts$band))
  if (is.na(bac$band)) cat("Bacon: skipped\n") else
    cat(sprintf("Bacon forbidden weight: %.1f%% [%s]\n", bac$forbidden_pct, bac$band))
  cat(sprintf("Negative weight sum %.3f, negative cells %.1f%%, sigma_fe/|beta| %.2f [%s]\n",
              wts$neg_sum, wts$cell_pct, wts$ratio, wts$band))
  cat(sprintf("Overall severity: %s\n", overall))
  invisible(list(bacon = bac, weights = wts, overall = overall))
}

res <- diagnose_twfe(mpdta, "lemp", "countyreal", "year", "D")
# Bacon forbidden weight: 5.4% [MINIMAL]
# Negative weight sum 0.011, negative cells 6.9%, sigma_fe/|beta| 2.26 [MILD]
# Overall severity: MILD
```

## Treatment Monotonicity Validation

Bacon decomposition and the binary-absorbing estimators require that units
never switch from treated back to untreated. Check this before Step 2:

```r
validate_treatment_monotonicity <- function(data, id_var, time_var, treat_var) {
  ordered <- data[order(data[[id_var]], data[[time_var]]), ]
  drops <- ave(ordered[[treat_var]], ordered[[id_var]],
               FUN = function(d) c(0, diff(d)))
  violations <- unique(ordered[[id_var]][drops < 0])
  if (length(violations) > 0) {
    warning(sprintf(
      "Treatment reverts for %d unit(s): %s\nUse DIDmultiplegtDYN for reversible treatments (see did-advanced-methods.md).",
      length(violations), paste(head(violations, 5), collapse = ", ")))
  }
  length(violations) == 0
}

validate_treatment_monotonicity(mpdta, "countyreal", "year", "D")  # TRUE
```

## Fallback When Panel Cannot Be Balanced

`bacon()` stops on unbalanced panels; TwoWayFEWeights does not. Options:

1. **Use TwoWayFEWeights alone.** Its three measures set the severity.
2. **Balance a subsample for Bacon.** Keep periods observed for at least 90%
   of units, then keep units observed in every kept period. Report that the
   Bacon diagnostic describes this subsample, not the full panel.
   ```r
   balance_for_bacon <- function(df, id, time, min_coverage = 0.9) {
     n_units <- length(unique(df[[id]]))
     coverage <- tapply(df[[id]], df[[time]], function(x) length(unique(x))) / n_units
     keep_t <- as.numeric(names(coverage)[coverage >= min_coverage])
     df <- df[df[[time]] %in% keep_t, ]
     n_obs <- tapply(df[[time]], df[[id]], function(x) length(unique(x)))
     keep_id <- names(n_obs)[n_obs == length(keep_t)]
     df[as.character(df[[id]]) %in% keep_id, ]
   }
   ```
3. **Skip the diagnostics.** If you will use robust estimators regardless,
   go to Step 3 and record why the diagnostics were skipped.

If the weights severity is MODERATE or SEVERE, the conclusion (use robust
estimators) does not depend on Bacon.

---

## When Diagnostics Are Not Needed

- **One treatment date with never-treated units**: no forbidden comparisons
  and no negative weights arise.
- **Two periods**: TWFE equals the 2x2 DiD.
- **Already using robust estimators**: the diagnostics only document why.

---

## Scalability: Large Panels

`bacon()` compares timing groups, not units, so the number of 2x2
comparisons grows with the square of the number of cohorts. Each comparison,
however, runs `lm()` with a dummy for every unit, which makes the run time
grow faster than the square of the number of units. Timings on simulated
panels (10 periods, 5 cohorts plus never-treated, 25 comparisons):

| Units | `bacon()` | `twowayfeweights()` |
|-------|-----------|---------------------|
| 500 | 0.3 s | 0.2 s |
| 1,000 | 1.5 s | 0.5 s |
| 2,000 | 11.6 s | 0.7 s |

Above about 1,000 units (the MCP cutoff), prefer one of these strategies.

### Strategy 1: Aggregate to the Assignment Level

If treatment is assigned at a higher level (e.g., a state policy observed in
county data), average to that level first:

```r
# df: unit-level panel with columns state, year, outcome, D (D constant
# within state-year because treatment is assigned by state)
df_state <- aggregate(cbind(outcome, D) ~ state + year, data = df, FUN = mean)
bacon_state <- bacondecomp::bacon(outcome ~ D, data = df_state,
                                  id_var = "state", time_var = "year")
```

Aggregation changes the regression being decomposed (each state now has equal
weight), so report the level at which the diagnostic was run.

### Strategy 2: Subsample Never-Treated Units

Keep every treated unit and a random sample of never-treated units:

```r
set.seed(42)
treated_ids <- unique(df$unit_id[df$first_treat > 0])
control_ids <- unique(df$unit_id[df$first_treat == 0])
sampled <- control_ids[sample.int(length(control_ids), min(500, length(control_ids)))]
df_sub <- df[df$unit_id %in% c(treated_ids, sampled), ]
bacon_sub <- bacondecomp::bacon(outcome ~ D, data = df_sub,
                                id_var = "unit_id", time_var = "year")
```

Fewer never-treated units lower the weight on "Treated vs Untreated"
comparisons, so a subsample tends to overstate the forbidden share (12.8%
vs. 9.7% for the full panel in a simulated example). Read it as
conservative.

### Strategy 3: TwoWayFEWeights Only

`twowayfeweights()` runs one regression and scales to large panels. Use
`weights_severity()` from the
[combined function](#combined-diagnostic-function) on the full panel.
