# fect: Additional Practical Notes

Curated caveats for `fect`, checked against the installed help and local runs of
`fect` 2.1.0 and `gsynth` 1.3.1 (2026-12-09). CRAN has `fect` 2.4.5, not yet
validated here.

## Relation to gsynth

- Since `gsynth` 1.3.0, `gsynth()` is a thin wrapper: it calls
  `fect::fect(method = "gsynth")` and relabels the result.
- `gsynth()` stops with "Gsynth can't be used when treatments have reversals."
  Use `fect()` (`method = "fe"`, `"ife"`, or `"mc"`) for reversible treatment.
- Defaults differ: `fect()` uses `force = "two-way"`, `r = 0`, `se = FALSE`,
  `nboots = 200`, and `parallel = TRUE`; `gsynth()` uses `force = "unit"`.

## Verified Behavior

- Treatment must be binary (0/1). Unbalanced panels are allowed.
- `out$est.avg` holds the overall ATT; `out$est.att` the effects by period
  relative to onset (with counts); `out$est.att.off` the switch-off effects.
- `placeboTest = TRUE` with `placebo.period = c(-2, 0)` reports `est.placebo`;
  `carryoverTest = TRUE` with `carryover.period = c(1, 3)` reports `est.carryover`.
- `out$test.out` holds the pre-trend F test (`f.p`) and the equivalence test
  (`tost.equiv.p`). A small `f.p` rejects zero pre-treatment effects; a large
  `tost.equiv.p` means equivalence within the threshold is not established.
- `plot(out, type = "gap")` returns a `ggplot` object.

## Sensitivity Analysis (`fect_sens`)

- `fect_sens()` applies HonestDiD-style relative-magnitude and smoothness bounds
  to a `fect` fit. It needs the GitHub-only `HonestDiDFEct` package
  ([lzy318/HonestDiDFEct](https://github.com/lzy318/HonestDiDFEct)); without it
  the call stops with "Optional dependency HonestDiDFEct not available".
- Fit with `se = TRUE` and `placeboTest = TRUE` (it reads `placebo.period` and
  the event-study covariance). Its default `l_vec` weights post-periods by
  treated-unit counts. Not run here, because `HonestDiDFEct` is not installed.

## Consistency Checks

- Report the imputation method, `force`, the number of factors (`r.cv`), and
  `nboots` with every estimate.
- Run the placebo and equivalence tests before interpreting `est.avg`.
- Set `seed` for reproducible bootstrap and cross-validation results.
