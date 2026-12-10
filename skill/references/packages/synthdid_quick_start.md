# synthdid: Quick Start

## Contents

- [How To Use This File](#how-to-use-this-file)
- [Quick Workflow](#quick-workflow)
- [Repository Highlights](#repository-highlights)
- [Layer 5 Source (GitHub)](#layer-5-source-github)
- [Installed Help Topics](#installed-help-topics)
- [Common Use Case Example](#common-use-case-example)
- [Reading Strategy](#reading-strategy)

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## How To Use This File

- Start here for block adoption: all treated units start at the same time.
- `synthdid` is GitHub-only (not on CRAN) and has been dormant since early 2024.
- For inference caveats and repository notes, read `synthdid-additional.md`.

## Quick Workflow

1. Build `Y`, `N0`, `T0` with `panel.matrices(...)` from a balanced panel.
2. Estimate with `synthdid_estimate(...)` (or `sc_estimate(...)` / `did_estimate(...)`
   for comparison).
3. Compute uncertainty with `vcov(estimate, method = ...)`. With one treated
   unit, only `method = "placebo"` works: `"bootstrap"` and `"jackknife"`
   return `NA`.
4. Diagnose fit and weights with `plot()` and the control-weight functions.

## Repository Highlights

- Inference methods are explicit in `vcov.R` (placebo, bootstrap, jackknife).
- Plotting support is rich (`synthdid_plot`, `synthdid_units_plot`, placebo plots).

## Layer 5 Source (GitHub)

- **Repo**: [synth-inference/synthdid](https://github.com/synth-inference/synthdid)
- **Key files**: `R/synthdid.R`, `R/vcov.R`, `R/plot.R`, `R/solver.R`
- **Install**: `remotes::install_github("synth-inference/synthdid")`

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R synthdid
Rscript scripts/package-doc.R synthdid synthdid_estimate
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly. Without a local
installation, read the `man/` pages of the
[GitHub repository](https://github.com/synth-inference/synthdid).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

California Proposition 99 (one treated state), the package's built-in data.

```r
library(synthdid)

data("california_prop99")
setup <- panel.matrices(california_prop99)
tau_hat <- synthdid_estimate(setup$Y, setup$N0, setup$T0)

# One treated unit: placebo is the only usable variance estimator
set.seed(12345)
se <- sqrt(vcov(tau_hat, method = "placebo"))
sprintf("Point estimate: %1.2f (placebo SE %1.2f)", tau_hat, se)
sprintf("95%% CI: (%1.2f, %1.2f)", tau_hat - 1.96 * se, tau_hat + 1.96 * se)

sqrt(vcov(tau_hat, method = "jackknife"))   # NA with one treated unit
sqrt(vcov(tau_hat, method = "bootstrap"))   # NA with one treated unit

plot(tau_hat)
```

## Reading Strategy

- Use this quick-start file to choose the right function first.
- Look up the needed topic using the installed-help commands above.
- Use `synthdid-additional.md` for implementation caveats and repository-derived gotchas.
