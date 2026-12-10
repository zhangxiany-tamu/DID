# YatchewTest: Additional Practical Notes

Curated notes for `YatchewTest`, checked against the installed help and local
runs of `YatchewTest` 1.1.1 (2026-12-09).

## Repository Coverage

- **Repo**: [Credible-Answers/yatchew_test](https://github.com/Credible-Answers/yatchew_test)
- Full R source, a C++ sorting backend, man pages, DESCRIPTION, and NAMESPACE.

## Key Source Files

| File | Key Functions | When to Read |
|------|--------------|--------------|
| `R/yatchew_test.R` | `yatchew_test()`, `yatchew_test.data.frame()` | Test statistic, heteroskedasticity-robust variant, and path plot |
| `R/nearest_neighbor_sort.R` | `nearest_neighbor_sort()` | Sorting for multivariate `D` |
| `R/path_plot.R` | `path_plot()` | Plot of the sorted path when `D` has two variables |
| `R/print.R` | `print.yatchew_test()` | Output formatting |
| `src/msort.cpp` | Internal C++ sort | Performance-critical sorting backend via Rcpp |

## Result Structure (Verified)

- The result is a list with `args`, `results`, and `null`.
- `results` is a one-row matrix with columns `σ²_lin`, `σ²_diff`, `T`,
  `p-value`, and `N`. Read the p-value as `result$results[, "p-value"]`;
  `result$p_value` is `NULL`, so `if (result$p_value < 0.05)` errors.

## Method Notes

- The test sorts observations by `D`, estimates the residual variance from
  first differences of `Y`, and compares it with the OLS residual variance.
- `het_robust = TRUE` uses the heteroskedasticity-robust statistic of
  de Chaisemartin and D'Haultfoeuille; the default assumes homoskedasticity,
  which over-rejects when it fails.
- With several variables in `D`, a nearest-neighbor path orders the data; the
  multivariate test's power and consistency are not established theoretically.

## Consistency Checks

- Keep linearity-test conclusions separate from causal identification claims.
- Report the polynomial order tested and whether the robust statistic was used.
