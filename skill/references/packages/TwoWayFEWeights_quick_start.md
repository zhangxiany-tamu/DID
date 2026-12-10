# TwoWayFEWeights: Quick Start

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## How To Use This File

- Start here for package orientation and function selection.
- For current arguments and package examples, use [installed help](#installed-help-topics).
- For repository-derived caveats and internal pipeline notes, read `TwoWayFEWeights-additional.md`.

## Quick Workflow

1. Run `twowayfeweights(...)` on your TWFE specification, with `D` the 0/1 indicator for "treated in this period".
2. Choose `type`: `"feTR"` (TWFE regression under common trends), `"feS"` (TWFE under common trends and effects that do not change over time), `"fdTR"` / `"fdS"` (first-difference regression: pass the first-differenced outcome and treatment, and for `"fdTR"` also the treatment level as `D0`).
3. Inspect the negative weights and, with `summary_measures = TRUE`, the smallest heterogeneity in the cell effects that could reverse the sign (see [Step 2](../did-step-2-diagnostics.md#severity-thresholds)).
4. Use the print method for standardized reporting.

## Layer 5 Source (GitHub)

- **Repo**: [Credible-Answers/twowayfeweights](https://github.com/Credible-Answers/twowayfeweights)
- **Key files**: `R/TwoWayFEWeights.R`

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R TwoWayFEWeights
Rscript scripts/package-doc.R TwoWayFEWeights twowayfeweights
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly.

Without a local installation, read the reference manual for the version you
plan to install on [CRAN](https://cran.r-project.org/package=TwoWayFEWeights).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

This example demonstrates how to diagnose TWFE bias using the de Chaisemartin-D'Haultfoeuille weight decomposition. The key output is whether **negative weights** exist and how large they are — negative weights mean the TWFE estimate can be of opposite sign to every individual treatment effect.

```r
library(TwoWayFEWeights)
library(did)

data(mpdta)
# D = 1 when the county is treated in that year
mpdta$D <- as.integer(mpdta$first.treat > 0 & mpdta$year >= mpdta$first.treat)

# TWFE weight decomposition
weights_result <- twowayfeweights(
  mpdta,
  Y = "lemp",               # Log teen employment
  G = "countyreal",         # County identifier
  T = "year",               # Time variable
  D = "D",                  # Treated in this year
  type = "feTR",            # TWFE regression, common trends
  summary_measures = TRUE   # Show sensitivity measures
)

# View formatted summary
print(weights_result)

# KEY DIAGNOSTIC: Interpret the weight decomposition
cat(sprintf("TWFE beta: %.4f\n", weights_result$beta))                 # -0.0365
cat(sprintf("Positive weights: %d (sum = %.4f)\n",
            weights_result$nr_plus, weights_result$sum_plus))          # 271 (1.0109)
cat(sprintf("Negative weights: %d (sum = %.4f)\n",
            weights_result$nr_minus, weights_result$sum_minus))        # 20 (-0.0109)

# Smallest standard deviation of the cell effects compatible with beta
# and an average effect of zero (0.0827, 2.3 times |beta|)
cat(sprintf("sigma_fe: %.4f\n", weights_result$sensibility))
# Smallest one compatible with beta and every cell effect having the
# opposite sign (0.852); computed only when some weights are negative
if (weights_result$nr_minus > 0) {
  cat(sprintf("sigma_fe (opposite signs): %.4f\n", weights_result$sensibility2))
}
```

On `mpdta` only 20 of 291 weights are negative and they sum to -0.011. The cell effects would need a standard deviation of 0.083 (2.3 times |beta|) for the average effect to be zero despite the TWFE coefficient of -0.0365, so negative weights are a minor concern here.

## Reading Strategy

- Use this file to select `type` and diagnostics workflow.
- Use installed help for current arguments.
- Use source file references when debugging edge-case input handling.
