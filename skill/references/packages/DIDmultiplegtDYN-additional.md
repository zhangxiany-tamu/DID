# DIDmultiplegtDYN: Additional Practical Notes

Curated notes for `DIDmultiplegtDYN`, checked against the installed help and
local runs of version 2.3.0 (2026-12-09). CRAN has 2.4.1, not yet validated here.

## Repository Coverage

- **Repo**: [Credible-Answers/did_multiplegt_dyn](https://github.com/Credible-Answers/did_multiplegt_dyn)
- Exported function: `did_multiplegt_dyn`, with `print`, `summary`, and `rnames` methods.
- Data: `favara_imbs` (Favara and Imbs 2015).

## Verified Behavior

- 2.3.0 needs `library(polars)` before the call; with polars only loaded as a
  namespace, estimation fails with "object 'pl' not found".
- The result has `args`, `results`, `coef`, and `plot`. `results$Effects` and
  `results$Placebos` are matrices; `results$p_jointeffects` and
  `results$p_jointplacebo` hold the joint tests.
- `plot` is a `ggplot` object even with `graph_off = TRUE`.
- Standard errors are clustered at the group level by default; `cluster` can
  only choose a coarser level.
- Without `continuous`, a design in which every group starts at a different
  dose stops with a "Design Restriction 1" error.

## Inference With `continuous`

- The help warns that variances with `continuous` lack a proven asymptotic
  normality result; they are conservative with a correct polynomial order and
  can be liberal when the order is too high.
- Use `bootstrap = <replications>` (clustered when `cluster` is set). It is slow:
  50 replications took about 3 minutes on a 3,200-row panel.

## Consistency Checks

- Verify placebo and effect horizons are feasible before long event-study grids.
- If `same_switchers_pl` is used, check compatibility with the other options.
- Report the polynomial order used with `continuous`.
