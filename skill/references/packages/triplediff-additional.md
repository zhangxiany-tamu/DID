# triplediff: Additional Practical Notes

Curated caveats for `triplediff`, checked against the installed help, `NEWS.md`,
and local runs of `triplediff` 0.2.4 (2026-12-09).

## Version and Status

- **Repo**: [marcelortizv/triplediff](https://github.com/marcelortizv/triplediff);
  CRAN 0.2.4 (the GitHub README mentions 0.3.0 in development).
- Requires R 4.3 or later and `BMisc` 1.4.9 or later (compiled code via `Rcpp`).
- The registry marks it as `manual`: install it only for DDD designs.

## Coding Rules (Verified)

- Never-enabled groups: `gname` = 0 or `Inf` give identical estimates. `NA`
  drops those rows (with a warning) and then fails with "There is no available
  never-treated group".
- `pname` is a 0/1 eligibility indicator within each group.
- Unbalanced panels need `allow_unbalanced_panel = TRUE` (supported since
  0.2.0); repeated cross sections use `panel = FALSE`.

## Inference

- Multiple periods: `ddd(cluster = "var", boot = FALSE)` gives analytical
  cluster-robust standard errors (since 0.2.3). Two-period designs still need
  `boot = TRUE` for clustered inference.
- `agg_ddd(cluster =)` must name the variable used in `ddd()`. If `ddd()` was
  fit without clustering, `agg_ddd()` warns and reports i.i.d. standard errors.
- `boot = TRUE` switches `cband` to `TRUE` (with a warning) and draws one
  multiplier per cluster; set a seed first.
- `base_period = "universal"` normalizes `e = -1` to 0; use it when event-study
  pre-periods feed pre-trend checks or HonestDiD.

## Consistency Checks

- Report both the enabling rule (`gname`) and the eligibility rule (`pname`).
- With covariates, do not build DDD as the difference of two separately fitted
  DiD estimates; `ddd()` combines the three comparison cells in one doubly
  robust estimator (Ortiz-Villavicencio and Sant'Anna 2025).
- Keep `control_group` and `base_period` fixed across specifications you compare.
