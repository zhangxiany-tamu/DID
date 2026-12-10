# Difference-in-differences report

Generated 2026-12-10 00:56. The summary comes first; the sections then follow the five steps, and the session's object handles are listed at the end.

---
## Contents

- [Summary](#summary)
- [1. Design](#1-design)
- [2. TWFE diagnostics](#2-twfe-diagnostics)
- [3. Estimates](#3-estimates)
- [4. Pre-trend power](#4-pre-trend-power)
- [5. Sensitivity](#5-sensitivity)
- [Figures](#figures)
- [Session objects](#session-objects)


## Summary

- **Design**: staggered adoption; 500 units over 5 periods; treatment cohorts 2004, 2006, 2007; 309 never-treated units.
- **Assignment**: Treatment timing is constant within state (29 groups, 13 treated). If treatment was assigned by state, cluster by it (cluster_var = "state"); clustering by unit would understate uncertainty.
- **Main estimate** (Callaway–Sant'Anna): overall ATT -0.03976 (SE 0.01708, 95% CI [-0.07325, -0.006279]), the average effect over treated unit-periods (did's simple aggregation: each post-treatment cohort-period cell weighted by cohort size). Standard errors cluster by state: 29 clusters, 13 with treated units.
- **Pre-trend power** (reference period -1): the pre-test would detect a linear pre-trend of slope 0.03374 per period, in outcome units, with 80% power; if the trend continued after treatment, it would bias the overall ATT by 0.05229 (131% of its estimate).
- **Sensitivity** (HonestDiD, relative magnitudes): the overall ATT (post-period effects e=0..3 weighted by treated units: 191, 60, 20, 20) = -0.03976; original 95% CI [-0.05861, -0.02092]; breakdown Mbar = 0.39 (rounded down).

### Cautions

- Some event times rest on fewer than 10 treated clusters of state (e = -4: 9; e = 1: 4; e = 2: 1; e = 3: 1), so their standard errors, and averages that include them, are less reliable.
- The target uses event times that rest on fewer than 10 treated clusters of state (e = 1: 4; e = 2: 1; e = 3: 1); the robust intervals inherit their standard errors, which can be too small.
- HonestDiD treats the event-time weights as fixed: its original CI uses a standard error of 0.00962 for the overall ATT, while the estimator's own standard error, which also reflects uncertainty in the cohort shares, is 0.0171. The robust intervals are narrower to a similar degree, so the breakdown value may overstate robustness.


## 1. Design

### Design
_handle `design_profile_1`_

- timing: STAGGERED; route: STAGGERED
- 500 units, 5 periods; treatment cohorts: 2004, 2006, 2007
- ever treated: 191; never treated: 309
- balanced: TRUE; absorbing: TRUE
- assignment level: Treatment timing is constant within state (29 groups, 13 treated). If treatment was assigned by state, cluster by it (cluster_var = "state"); clustering by unit would understate uncertainty.

## 2. TWFE diagnostics

### TWFE diagnostics
_handle `twfe_diagnostic_1`_

These describe the comparisons a two-way fixed-effects regression makes; they do not measure its bias, and they do not test the design.

- **overall severity**: MILD
- Goodman-Bacon decomposition: forbidden comparisons (later- vs earlier- or always-treated units) carry 5.39% of the TWFE weight (MINIMAL); TWFE β = -0.03655 across 9 2×2 comparisons
- TwoWayFEWeights (MILD): 20 of 291 treated cells get negative weights (6.87%); negative weights sum to -0.01085; σ_fe/|β| = 2.26; TWFE β = -0.03655
- recommendation: Report TWFE alongside at least one robust estimator (CS) as a robustness check.

## 3. Estimates

### Estimator comparison

| Estimator | Comparison group | Overall ATT |
|---|---|---:|
| Callaway–Sant'Anna | not-yet-treated units | -0.03976 |
| Sun–Abraham | never-treated units | -0.03995 |
| Imputation (Borusyak–Jaravel–Spiess) | not-yet-treated units | -0.04771 |
| Two-stage DiD (Gardner) | not-yet-treated units | -0.04771 |
| Roth–Sant'Anna (staggered) | not-yet-treated units | -0.04705 |

Median -0.04705, standard deviation 0.00419, range [-0.04771, -0.03976]; 0 positive, 5 negative.

> Same sign, and dispersion below half the median. The estimators target the same average but differ in comparison groups and in how they estimate untreated outcomes, so agreement shows the answer does not hinge on those choices. It is not independent confirmation: every estimator uses the same data and relies on parallel trends.


### Callaway–Sant'Anna
_handle `estimate_1`_

- overall ATT: -0.03976 (SE 0.01708, 95% CI [-0.07325, -0.006279])
- estimand: the average effect over treated unit-periods (did's simple aggregation: each post-treatment cohort-period cell weighted by cohort size)
- comparison group: not-yet-treated units
- Standard errors cluster by state: 29 clusters, 13 with treated units.
- sample: n_obs = 2500, n_units = 500, n_cohorts = 3

Event study:

| Event time | Estimate | SE | Treated cohorts | Treated clusters |
|---:|---:|---:|---|---:|
| -4 | 0.003306 | 0.04014 | 2007 | 9 |
| -3 | 0.02696 | 0.0288 | 2006, 2007 | 12 |
| -2 | 0.02427 | 0.02249 | 2006, 2007 | 12 |
| -1 | 0 (reference) |  |  |  |
| 0 | -0.01892 | 0.00989 | 2004, 2006, 2007 | 13 |
| 1 | -0.05359 | 0.02224 | 2004, 2006 | 4 |
| 2 | -0.1363 | 0.02055 | 2004 | 1 |
| 3 | -0.1008 | 0.02206 | 2004 | 1 |

Notes:

- Some event times rest on fewer than 10 treated clusters of state (e = -4: 9; e = 1: 4; e = 2: 1; e = 3: 1), so their standard errors, and averages that include them, are less reliable.

### Sun–Abraham
_handle `estimate_2`_

- overall ATT: -0.03995 (SE 0.01025, 95% CI [-0.06003, -0.01987])
- estimand: the average effect over treated unit-periods (fixest's ATT aggregation of the cohort-period effects)
- comparison group: never-treated units
- Standard errors cluster by state: 29 clusters, 13 with treated units.
- sample: n_obs = 2500, n_units = 500, n_cohorts = 3

Event study:

| Event time | Estimate | SE | Treated cohorts | Treated clusters |
|---:|---:|---:|---|---:|
| -4 | 0.003306 | 0.03981 | 2007 | 9 |
| -3 | 0.02502 | 0.02875 | 2006, 2007 | 12 |
| -2 | 0.02446 | 0.02205 | 2006, 2007 | 12 |
| 0 | -0.01993 | 0.009971 | 2004, 2006, 2007 | 13 |
| 1 | -0.05096 | 0.01941 | 2004, 2006 | 4 |
| 2 | -0.1373 | 0.02369 | 2004 | 1 |
| 3 | -0.1008 | 0.02123 | 2004 | 1 |

Notes:

- Some event times rest on fewer than 10 treated clusters of state (e = -4: 9; e = 1: 4; e = 2: 1; e = 3: 1), so their standard errors, and averages that include them, are less reliable.

### Imputation (Borusyak–Jaravel–Spiess)
_handle `estimate_3`_

- overall ATT: -0.04771 (SE 0.01866, 95% CI [-0.08429, -0.01113])
- estimand: the average effect over treated unit-periods (the imputation estimator's static ATT)
- comparison group: not-yet-treated units
- Standard errors cluster by state: 29 clusters, 13 with treated units.
- sample: n_obs = 2500, n_units = 500, n_cohorts = 3

Event study:

| Event time | Estimate | SE | Treated cohorts | Treated clusters |
|---:|---:|---:|---|---:|
| -4 | -0.001395 | 0.03727 | 2007 | 9 |
| -3 | 0.02384 | 0.02943 | 2006, 2007 | 12 |
| -2 | 0.02168 | 0.02139 | 2006, 2007 | 12 |
| 0 | -0.03107 | 0.02104 | 2004, 2006, 2007 | 13 |
| 1 | -0.05223 | 0.03196 | 2004, 2006 | 4 |
| 2 | -0.1361 | 0.01862 | 2004 | 1 |
| 3 | -0.1047 | 0.01839 | 2004 | 1 |

Notes:

- Some event times rest on fewer than 10 treated clusters of state (e = -4: 9; e = 1: 4; e = 2: 1; e = 3: 1), so their standard errors, and averages that include them, are less reliable.

### Two-stage DiD (Gardner)
_handle `estimate_4`_

- overall ATT: -0.04771 (SE 0.02171, 95% CI [-0.09026, -0.005158])
- estimand: the average effect over treated unit-periods (the two-stage static ATT)
- comparison group: not-yet-treated units
- Standard errors cluster by state: 29 clusters, 13 with treated units.
- sample: n_obs = 2500, n_units = 500, n_cohorts = 3

Event study:

| Event time | Estimate | SE | Treated cohorts | Treated clusters |
|---:|---:|---:|---|---:|
| -4 | -0.009849 | 0.01289 | 2007 | 9 |
| -3 | 0.009536 | 0.008443 | 2006, 2007 | 12 |
| -2 | 0.007644 | 0.006621 | 2006, 2007 | 12 |
| 0 | -0.03107 | 0.02186 | 2004, 2006, 2007 | 13 |
| 1 | -0.05223 | 0.03339 | 2004, 2006 | 4 |
| 2 | -0.1361 | 0.01862 | 2004 | 1 |
| 3 | -0.1047 | 0.01839 | 2004 | 1 |

Notes:

- Some event times rest on fewer than 10 treated clusters of state (e = -4: 9; e = 1: 4; e = 2: 1; e = 3: 1), so their standard errors, and averages that include them, are less reliable.
- did2s pre-period coefficients are not comparable placebo estimates (the first stage uses the same units' pre-treatment observations, so pre-period residuals are mechanically small). Pre-trend power and HonestDiD results built on them should be read with caution; prefer cs or sa for Steps 4-5.

### Roth–Sant'Anna (staggered)
_handle `estimate_5`_

- overall ATT: -0.04705 (SE 0.01161, 95% CI [-0.06982, -0.02429])
- estimand: the average effect over treated unit-periods (staggered's simple estimand: cohort-period effects weighted by cohort size)
- comparison group: not-yet-treated units
- Standard errors cluster by state: 29 clusters, 13 with treated units (requested, but this estimator did not apply it).
- sample: n_obs = 2500, n_units = 500, n_cohorts = 3

Event study:

| Event time | Estimate | SE | Treated cohorts | Treated clusters |
|---:|---:|---:|---|---:|
| -4 | -0.1356 | 0.05286 | 2007 | 9 |
| -3 | 0.0164 | 0.03686 | 2006, 2007 | 12 |
| -2 | 0.01198 | 0.03586 | 2006, 2007 | 12 |
| -1 | 0 (reference) |  |  |  |
| 0 | -0.01749 | 0.01203 | 2004, 2006, 2007 | 13 |
| 1 | -0.07054 | 0.01646 | 2004, 2006 | 4 |
| 2 | -0.1615 | 0.03115 | 2004 | 1 |
| 3 | -0.1138 | 0.03406 | 2004 | 1 |

Notes:

- Some event times rest on fewer than 10 treated clusters of state (e = -4: 9; e = 1: 4; e = 2: 1; e = 3: 1), so their standard errors, and averages that include them, are less reliable.
- staggered cannot cluster: its standard errors treat units as independent, so they ignore the grouping by state.
- staggered pre-period coefficients are not comparable placebo estimates (staggered uses efficient-weighted contrasts under random timing, not the g-1 baseline 2x2 contrasts). Pre-trend power and HonestDiD results built on them should be read with caution; prefer cs or sa for Steps 4-5.

### Event study for Steps 4 and 5 (Callaway–Sant'Anna)
_handle `event_study_1`_

- event times: -4, -3, -2, 0, 1, 2, 3; reference period: -1
- covariance: full (source: influence_function_clustered)

## 4. Pre-trend power

### Pre-trend power
_handle `power_result_1`_

- reference period: -1; hypothesized trend = slope × (t + 1), in outcome units
- detectable slope at power = 0.50: 0.02272 per period; if the trend continued after treatment, it would bias the overall ATT by 0.03521 (89% of its estimate)
- detectable slope at power = 0.80: 0.03374 per period; if the trend continued after treatment, it would bias the overall ATT by 0.05229 (131% of its estimate)

## 5. Sensitivity

### HonestDiD sensitivity (relative magnitudes)
_handle `honest_result_1`_

- HonestDiD target: overall ATT (post-period effects e=0..3 weighted by treated units: 191, 60, 20, 20)
- target estimate: -0.03976 (SE 0.009615 from the event-study covariance, with the target weights held fixed)
- original (non-robust) 95% CI: [-0.05861, -0.02092]
- breakdown Mbar: 0.39 (rounded down). Definition: the largest tested Mbar whose robust CI still excludes zero.
- n_pre = 3, n_post = 4

| Mbar | Robust lower | Robust upper |
|---:|---:|---:|
| 0 | -0.05833 | -0.02137 |
| 0.5 | -0.09721 | 0.009432 |
| 1 | -0.1434 | 0.05525 |
| 1.5 | -0.1904 | 0.1022 |
| 2 | -0.1923 | 0.1496 |

Notes:

- The target uses event times that rest on fewer than 10 treated clusters of state (e = 1: 4; e = 2: 1; e = 3: 1); the robust intervals inherit their standard errors, which can be too small.
- HonestDiD treats the event-time weights as fixed: its original CI uses a standard error of 0.00962 for the overall ATT, while the estimator's own standard error, which also reflects uncertainty in the cohort shares, is 0.0171. The robust intervals are narrower to a similar degree, so the breakdown value may overstate robustness.

## Figures

![rollout plot](rollout.png)

*rollout plot* (handle `plot_1`)

![Callaway–Sant'Anna event study, mpdta](event-study.png)

*Callaway–Sant'Anna event study, mpdta* (handle `plot_2`)

![HonestDiD relative magnitudes: overall ATT](honestdid.png)

*HonestDiD relative magnitudes: overall ATT* (handle `plot_3`)


## Session objects

Handles let a follow-up tool call or the replay export refer to each result.

| Handle | Kind | Details |
|---|---|---|
| `design_profile_1` | design profile |  |
| `estimate_1` | estimate |  |
| `estimate_2` | estimate |  |
| `estimate_3` | estimate |  |
| `estimate_4` | estimate |  |
| `estimate_5` | estimate |  |
| `event_study_1` | event study |  |
| `honest_result_1` | honest result |  |
| `panel_1` | panel | 2500 rows; columns year, countyreal, lpop, lemp, first.treat, treat, state |
| `plot_1` | plot |  |
| `plot_2` | plot |  |
| `plot_3` | plot |  |
| `power_result_1` | power result |  |
| `twfe_diagnostic_1` | twfe diagnostic |  |

