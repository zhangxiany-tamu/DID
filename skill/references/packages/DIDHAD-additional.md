# DIDHAD: Additional Practical Notes

Curated caveats for `DIDHAD`, checked against the installed help and local runs
of `DIDHAD` 2.0.0 (2026-12-09).

## Version and Status

- **Repo**: [chaisemartinPackages/did_had](https://github.com/chaisemartinPackages/did_had);
  CRAN 2.0.0. `DIDmultiplegt` (2.0.0 and later) imports it for `mode = "had"`.
- Depends on `nprobust` (local polynomial bandwidths) and `YatchewTest`.

## Estimand and Tests

- The target is a weighted average of slopes (WAS): the effect per unit of dose,
  identified by comparing all groups with quasi-untreated groups whose dose is
  below an optimal bandwidth chosen by `nprobust::lprobust()`.
- The QUG test (section 3.3 of the paper) asks whether doses reach down to zero.
  Its p-value equals `1 / (1 + T)` with `T = D(1) / (D(2) - D(1))`, the smallest
  dose over the gap to the second smallest. It is repeated for each effect; equal
  values mean the treatment changes only once.
- `yatchew = TRUE` runs the heteroskedasticity-robust Yatchew test for each
  effect and placebo. If linearity is not rejected, an OLS regression of the
  outcome change on the dose is unbiased for the WAS.
- Placebos compare outcome changes before `F`; `trends_lin = TRUE` allows
  group-specific linear trends and uses up one placebo period.

## Verified Behavior

- `res$results$resmat` holds effects and placebos (estimate, SE, CI, `N`,
  bandwidth `BW`, `N.BW`, and the QUG `T` and `p.val`);
  `res$results$yatchew_test` holds the linearity tests.
- `res$plot` is a `ggplot` object even with `graph_off = TRUE`.
- `dynamic = TRUE` scales effects by the cumulative dose since `F` instead of
  the current dose.

## Consistency Checks

- Confirm that all groups share one adoption date; otherwise use `DIDmultiplegtDYN`.
- Report the bandwidth and the number of quasi-untreated groups (`N.BW`).
- Treat a QUG-test rejection as a design failure, not a robustness footnote.
