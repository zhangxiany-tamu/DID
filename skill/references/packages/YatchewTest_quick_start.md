# YatchewTest: Quick Start

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## How To Use This File

- Start here for testing whether a conditional mean is linear (or a polynomial
  of a given order) in a treatment dose.
- For current arguments, use [installed help](#installed-help-topics).
- For implementation notes, read `YatchewTest-additional.md`.

## Quick Workflow

1. Call `yatchew_test(data, Y, D, het_robust = TRUE)`; `order = k` tests a
   degree-k polynomial (`order = 0` tests a constant mean).
2. Read the p-value from `result$results[, "p-value"]`. The result has no
   `p_value` element.
3. Treat results as functional-form diagnostics, not identification tests.
4. In heterogeneous adoption designs, `DIDHAD::did_had(yatchew = TRUE)` runs
   the same test for each effect and placebo.

## Layer 5 Source (GitHub)

- **Repo**: [Credible-Answers/yatchew_test](https://github.com/Credible-Answers/yatchew_test)
- **Key files**: `R/yatchew_test.R`, `R/nearest_neighbor_sort.R`, `R/path_plot.R`, `R/print.R`

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R YatchewTest
Rscript scripts/package-doc.R YatchewTest yatchew_test.data.frame
```

The first command lists help topics and aliases from your installed version.
The second reads the data-frame method, which documents the arguments.
Use `--lib /path/to/R/library` to select a library explicitly. Without a local
installation, read the reference manual for the version you plan to install on
[CRAN](https://cran.r-project.org/package=YatchewTest).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

```r
library(YatchewTest)

set.seed(123)
n <- 1000
x <- rnorm(n)
y <- 2 + 0.5 * x + 0.3 * x^2 + rnorm(n)        # quadratic relationship
test_data <- data.frame(x = x, y = y)

linear <- yatchew_test(data = test_data, Y = "y", D = "x", het_robust = TRUE)
print(linear)
linear$results[, "p-value"]                     # about 8e-05: reject linearity

quadratic <- yatchew_test(data = test_data, Y = "y", D = "x",
                          het_robust = TRUE, order = 2)
quadratic$results[, "p-value"]                  # about 0.75: quadratic is fine
```

## Reading Strategy

- Use this file to pick the right test entry point.
- Use installed help for argument-level details.
- For deep function internals, consult the GitHub source linked in Layer 5 above.
