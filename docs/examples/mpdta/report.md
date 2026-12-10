# DID Analysis Report

Generated: 2026-12-09 18:30:29

Handles included: 14

## Contents

- [Step 1 — Panel and Design](#step-1--panel-and-design)
- [Step 2 — TWFE Diagnostics](#step-2--twfe-diagnostics)
- [Step 3 — Estimates](#step-3--estimates)
- [Step 4 — Power Analysis](#step-4--power-analysis)
- [Step 5 — Sensitivity](#step-5--sensitivity)
- [Plots](#plots)

---

## Step 1 — Panel and Design

### panel_1 (panel)
- rows: 2500
- columns: year, countyreal, lpop, lemp, first.treat, treat

### design_profile_1 (design profile)
- timing: STAGGERED
- route: STAGGERED
- n_units: 500, n_periods: 5
- n_cohorts: 3 (2004, 2006, 2007)
- balanced: TRUE, absorbing: TRUE
- ever-treated: 191, never-treated: 309

## Step 2 — TWFE Diagnostics

### twfe_diagnostic_1 (TWFE diagnostic)
- **overall severity**: MILD
- bacon: forbidden weight (later vs earlier/always treated) = 5.39% (MINIMAL), overall β = -0.03655 across 9 2×2 pairs
- weights (MILD): sum of negative weights = 0.01085, negative-weight cells = 6.87% (271 positive / 20 negative), sensitivity σ_fe/|β| = 2.26, TWFE β = -0.03655
- recommendation: Report TWFE alongside at least one robust estimator (CS) as a robustness check.

## Step 3 — Estimates

### Estimator Agreement

| Handle | Estimator | Overall ATT |
|---|---|---:|
| estimate_1 | cs | -0.03976 |
| estimate_2 | sa | -0.03995 |
| estimate_3 | bjs | -0.04771 |
| estimate_4 | did2s | -0.04771 |
| estimate_5 | staggered | -0.04705 |

- median ATT: -0.04705
- std: 0.00419
- range: [-0.04771, -0.03976]
- signs: 0 positive, 5 negative

> Estimators agree qualitatively (same sign, dispersion <50% of |median|).

### estimate_1 (estimate: cs)
- overall ATT: -0.03976 (SE 0.01245, 95% CI [-0.06417, -0.01536])
- n_obs = 2500, n_units = 500, n_cohorts = 3
- event study: 8 points, event_time ∈ [-4, 3]
  - | event_time | estimate |
    |---:|---:|
    | -4 | 0.003306 |
    | -3 | 0.02696 |
    | -2 | 0.02427 |
    | -1 | 0 |
    | 0 | -0.01892 |
    | 1 | -0.05359 |
    | 2 | -0.1363 |
    | 3 | -0.1008 |

### estimate_2 (estimate: sa)
- overall ATT: -0.03995 (SE 0.0118, 95% CI [-0.06307, -0.01683])
- n_obs = 2500, n_units = 500, n_cohorts = 3
- event study: 7 points, event_time ∈ [-4, 3]
  - | event_time | estimate |
    |---:|---:|
    | -4 | 0.003306 |
    | -3 | 0.02502 |
    | -2 | 0.02446 |
    | 0 | -0.01993 |
    | 1 | -0.05096 |
    | 2 | -0.1373 |
    | 3 | -0.1008 |

### estimate_3 (estimate: bjs)
- overall ATT: -0.04771 (SE 0.01322, 95% CI [-0.07363, -0.02179])
- n_obs = 2500, n_units = 500, n_cohorts = 3
- event study: 7 points, event_time ∈ [-4, 3]
  - | event_time | estimate |
    |---:|---:|
    | -4 | -0.001395 |
    | -3 | 0.02384 |
    | -2 | 0.02168 |
    | 0 | -0.03107 |
    | 1 | -0.05223 |
    | 2 | -0.1361 |
    | 3 | -0.1047 |

### estimate_4 (estimate: did2s)
- overall ATT: -0.04771 (SE 0.01348, 95% CI [-0.07413, -0.02129])
- n_obs = 2500, n_units = 500, n_cohorts = 3
- event study: 7 points, event_time ∈ [-4, 3]
  - | event_time | estimate |
    |---:|---:|
    | -4 | -0.009849 |
    | -3 | 0.009536 |
    | -2 | 0.007644 |
    | 0 | -0.03107 |
    | 1 | -0.05223 |
    | 2 | -0.1361 |
    | 3 | -0.1047 |

### estimate_5 (estimate: staggered)
- overall ATT: -0.04705 (SE 0.01161, 95% CI [-0.06982, -0.02429])
- n_obs = 2500, n_units = 500, n_cohorts = 3
- event study: 8 points, event_time ∈ [-4, 3]
  - | event_time | estimate |
    |---:|---:|
    | -4 | -0.1356 |
    | -3 | 0.0164 |
    | -2 | 0.01198 |
    | -1 | 0 |
    | 0 | -0.01749 |
    | 1 | -0.07054 |
    | 2 | -0.1615 |
    | 3 | -0.1138 |

### event_study_1 (event study)
- event times: -4, -3, -2, 0, 1, 2, 3
- covariance: full (source: influence_function)

## Step 4 — Power Analysis

### power_result_1 (power analysis)
- reference period: -1; hypothesized trend = slope × (t + 1)
- detectable slope at power = 0.50: 0.01364
- detectable slope at power = 0.80: 0.0206

## Step 5 — Sensitivity

### honest_result_1 (sensitivity: relative_magnitudes)
- HonestDiD target: average of post-period effects e=0..3
- breakdown Mbar: 0.477. Definition: the largest tested Mbar whose robust CI still excludes zero.
- n_pre = 3, n_post = 4
- original (non-robust) CI: [-0.1157, -0.03906]
- robust CIs by Mbar:
  - | Mbar | lb | ub |
    |---:|---:|---:|
    | 0 | -0.1147 | -0.04033 |
    | 0.5 | -0.1539 | 0.001958 |
    | 1 | -0.2111 | 0.06148 |
    | 1.5 | -0.2737 | 0.1241 |
    | 2 | -0.3364 | 0.1876 |

## Plots

### plot_1 (plot)
- path: rollout.png
- kind: rollout

### plot_2 (plot)
- path: event-study.png
- kind: event_study

### plot_3 (plot)
- path: honestdid.png
- kind: honest_sensitivity


