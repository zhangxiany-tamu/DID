# synthdid: Additional Practical Notes

Curated notes for `synthdid`, checked against the installed help and local runs
of `synthdid` 0.0.9 (GitHub commit `70c1ce3`, 2026-12-09).

## Status

- **Repo**: [synth-inference/synthdid](https://github.com/synth-inference/synthdid)
- GitHub-only (not on CRAN) and dormant since early 2024. Record the commit SHA
  with results; `Rscript scripts/package-doc.R synthdid` prints it.
- Plotting emits ggplot2 deprecation warnings (`size` for lines); they are harmless.

## Inference

- `vcov(method = "placebo")` reassigns treatment to control units, so it needs
  more control units than treated units and assumes homogeneous errors.
- `"bootstrap"` and `"jackknife"` resample units and need at least two treated
  units: with one treated unit (California in `california_prop99`), both
  return `NA`.
- With several treated units, report results under at least two methods
  (placebo and jackknife) and explain differences.

## Repository Notes

- The repository includes experiment scripts and benchmarks besides package code.
- `R/vcov.R` implements all three variance estimators; `R/plot.R` implements
  `synthdid_plot` and `synthdid_units_plot`.

## Consistency Checks

- Validate the treated/control block (`N0`, `T0`) before estimation; adoption
  must be simultaneous.
- Treat the variance method as part of the specification, not a cosmetic choice.
