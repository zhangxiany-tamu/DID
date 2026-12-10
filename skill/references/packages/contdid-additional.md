# contdid: Additional Practical Notes

Curated caveats for `contdid`, checked against the installed help, `NEWS.md`, and
local runs of `contdid` 0.1.3 with `ptetools` 1.1.0 (2026-12-09).

## Version and Status

- **Repo**: [bcallaway11/contdid](https://github.com/bcallaway11/contdid); CRAN 0.1.3.
- Use 0.1.3 or later. Before 0.1.3, ACRT standard errors were too small,
  `control_group`, `base_period`, `clustervars`, and `bstrap = FALSE` were
  silently ignored, and dose-response curves were biased near the ends of the
  dose range. Before 0.1.2, level event-study estimates were biased.
- 0.1.3 requires `ptetools` 1.1.0, which fixes the sign of part of the `ATT(d)`
  influence function. Installation also pulls `npiv` and `BMisc`. The registry
  marks `contdid` as `manual`: install it only for continuous-dose designs.

## Verified Behavior

- `control_group` defaults to `"notyettreated"` (the first choice in the formals),
  although the argument description says `"nevertreated"`. Pass it explicitly.
- `cband` defaults to `FALSE` in the formals; pass `cband = TRUE` for uniform bands.
- `base_period` defaults to `"varying"`; use `"universal"` when event-study
  pre-period estimates feed pre-trend or sensitivity analysis.
- `bstrap = FALSE` gives analytical standard errors, cluster-robust with
  `clustervars`. Dose-specific effects still use the bootstrap, with a warning.
- Never-treated units use `gname = 0`; `dname` must be constant within a unit.
- `aggregation = "dose"` returns a `dose_obj`; `"eventstudy"` returns a
  `pte_results` object. Both have `summary()` methods and work with `ggcont_did()`.
- Without untreated units, only the slope (`ACRT`) is identified; `ATT(d)` and
  the overall ATT are reported as `NA`.

## Unsupported in 0.1.3

- Covariates: `xformula` must stay `~1`.
- Unbalanced panels: `allow_unbalanced_panel = TRUE` stops, and an unbalanced
  input with the default failed locally with an outcome-regression error.
  Balance the panel first.
- `treatment_type = "discrete"`.
- `aggregation = "none"`.
- Repeated cross sections (`panel = FALSE`) support only the level event study.
- `dose_est_method = "cck"` (nonparametric dose response) works only with two
  periods: no staggered adoption, event study, `clustervars`, or weights.

## Consistency Checks

- Report whether the target is a level (`ATT(d)`) or a slope (`ACRT(d)`); slope
  effects need a stronger parallel-trends assumption across doses.
- Keep `degree` and `num_knots` fixed across specifications you compare.
- State the comparison group (never-treated or not-yet-treated) in every report.
