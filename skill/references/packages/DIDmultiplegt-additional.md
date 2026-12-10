# DIDmultiplegt: Additional Practical Notes

Curated notes for `DIDmultiplegt`, checked against the installed help and local
runs of `DIDmultiplegt` 2.0.0, `DIDmultiplegtDYN` 2.3.0, and `DIDHAD` 2.0.0
(2026-12-09).

## Status

- **Repo**: [Credible-Answers/did_multiplegt](https://github.com/Credible-Answers/did_multiplegt);
  CRAN has 2.1.0 (2026-02-17), not yet validated here. Since 2.0.0 the package
  is a dispatcher over the de Chaisemartin and D'Haultfoeuille estimators. Call
  `DIDmultiplegtDYN` or `DIDHAD` directly.
- Imports `DIDmultiplegtDYN` and `DIDHAD`; installing it installs both.

## Migrating From the Removed API

Earlier versions of this skill documented an API that 2.0.0 does not have:

| Removed call | Current equivalent |
|---|---|
| `did_multiplegt(df, Y, G, T, D, estimator = "dyn", ...)` | `did_multiplegt_dyn(df, outcome, group, time, treatment, ...)` |
| `estimator = "stat"` | No such mode. `mode = "old"` (DID_M) only replicates old results. |
| `estimator = "had"` | `DIDHAD::did_had(...)` (heterogeneous adoption, no untreated groups) |
| `data("wagepan")` | `data("wagepan_mgt", package = "DIDmultiplegt")` |
| `plot(result)` | `result$plot` (a `ggplot` object) |

The removed call fails with "argument \"mode\" is missing, with no default".

## Verified Behavior

- `mode = "dyn"` returns a `did_multiplegt_dyn` object (`args`, `results`,
  `coef`, `plot`); `mode = "had"` returns a `did_had` object.
- `mode = "old"` computes DID_M (de Chaisemartin and D'Haultfoeuille 2020); the
  help recommends `"dyn"` for event studies because it is much faster.
- Load `polars` before the package when `mode = "dyn"` runs `DIDmultiplegtDYN`
  2.3.0. In headless sessions, set `options(rgl.useNULL = TRUE)` first.

## Consistency Checks

- Record the mode and the backend package versions with every estimate.
- Do not compare `mode = "old"` and `mode = "dyn"` estimates as if they targeted
  the same parameter; they differ in estimand and missing-data conventions.
