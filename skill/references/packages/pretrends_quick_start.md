# pretrends: Quick Start

## Contents

- [How To Use This File](#how-to-use-this-file)
- [Quick Workflow](#quick-workflow)
- [Layer 5 Source (GitHub)](#layer-5-source-github)
- [Installed Help Topics](#installed-help-topics)
- [Common Use Case Example](#common-use-case-example)
- [Reading Strategy](#reading-strategy)

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## How To Use This File

- Start here for package orientation and function selection.
- For current arguments and package examples, use [installed help](#installed-help-topics).
- For repository-derived implementation notes, read `pretrends-additional.md`.

## Quick Workflow

1. Install from GitHub (pretrends is not on CRAN): `remotes::install_github("jonathandroth/pretrends")`.
2. Use `slope_for_power(...)` for the linear trend a pre-test would detect with a given power. Pass `referencePeriod` explicitly: the event study's omitted period (-1, or -1 - anticipation for CS). The default 0 is wrong for event studies normalized at -1.
3. Run `pretrends(...)` with a hypothesized violation `deltatrue = slope * (tVec - referencePeriod)`, which is 0 at the reference period.
4. The pre-test behind both functions rejects when any pre-period coefficient has |t| > 1.96. It is not a joint Wald test, and there is no `alpha` argument.
5. Report the detectable slope alongside the pre-trend p-values.

## Layer 5 Source (GitHub)

- **Repo**: [jonathandroth/pretrends](https://github.com/jonathandroth/pretrends)
- **Key files**: `R/pretrends-plot.R`, `R/power-calculation-fns.R`, `R/utility_functions.R`

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R pretrends
Rscript scripts/package-doc.R pretrends pretrends
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly.

Without a local installation, read the help pages in the GitHub
[`man/`](https://github.com/jonathandroth/pretrends/tree/master/man) folder.
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

This example shows the full pretrends workflow: (1) find the detectable trend slope at a given power level, (2) compute conditional power and bias using `pretrends()`, and (3) visualize the results. The goal is to assess how informative a pre-trends test is — if even a large violation would go undetected, the test is weak.

```r
library(pretrends)

# Load example data (He and Wang event-study results)
beta <- pretrends::HeAndWangResults$beta
sigma <- pretrends::HeAndWangResults$sigma
tVec  <- pretrends::HeAndWangResults$tVec    # e.g., -4, -3, -2, 0, 1, 2, 3
referencePeriod <- -1

# Step 1: What linear trend slope would we detect 50% of the time?
slope50 <- slope_for_power(
  sigma = sigma,
  targetPower = 0.5,
  tVec = tVec,
  referencePeriod = referencePeriod
)
cat("Linear trend slope detectable with 50% power:", round(slope50, 4), "\n")   # 0.052

# Step 2: Full power analysis — given this hypothesized violation,
# what is the power, Bayes factor, and conditional bias?
pretrendsResults <- pretrends(
  betahat = beta,
  sigma = sigma,
  tVec = tVec,
  referencePeriod = referencePeriod,
  deltatrue = slope50 * (tVec - referencePeriod)   # linear trend, 0 at the reference
)

# Key outputs from df_power:
cat(sprintf("Power of pre-test: %.1f%%\n",
            100 * pretrendsResults$df_power$Power))   # 50.0% (78% with slope50 * tVec)
cat(sprintf("Bayes factor: %.3f\n",
            pretrendsResults$df_power$Bayes.Factor))

# df_eventplot shows event-study coefficients alongside hypothesized violation
# and the mean after pre-testing (conditional bias)
print(pretrendsResults$df_eventplot)

# Step 3: Visualize — the event_plot shows observed coefficients
# with the hypothesized trend overlaid
pretrendsResults$event_plot

# Compare across power levels
power_levels <- c(0.5, 0.8, 0.9)
slopes <- sapply(power_levels, function(p) {
  slope_for_power(sigma = sigma, targetPower = p,
                 tVec = tVec, referencePeriod = referencePeriod)
})
data.frame(Power = power_levels, Detectable_Slope = round(slopes, 4))
```

## Reading Strategy

- Use this file to pick the right power function.
- Use installed help for current arguments.
- Use source references when validating matrix alignment and numerical routines.
