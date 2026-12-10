# fect: Quick Start

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## Contents

- [How To Use This File](#how-to-use-this-file)
- [When To Use](#when-to-use)
- [Quick Workflow](#quick-workflow)
- [Layer 5 Source (GitHub)](#layer-5-source-github)
- [Installed Help Topics](#installed-help-topics)
- [Common Use Case Example](#common-use-case-example)
- [Reading Strategy](#reading-strategy)

## How To Use This File

- Start here for binary treatments that switch on and off, or when a factor
  model (interactive fixed effects) is needed.
- For current arguments, use [installed help](#installed-help-topics).
- For version notes and the sensitivity-analysis dependency, read `fect-additional.md`.

## When To Use

- Binary treatment that can turn on and off (reversible). `gsynth` refuses
  this case; `fect` handles it and reports switch-off effects.
- Parallel trends is doubtful but a low-rank factor structure is plausible
  (`method = "ife"` or `"mc"`).
- You want placebo, carryover, and equivalence tests of the identifying assumptions.

For non-binary or continuous treatments, use `DIDmultiplegtDYN` instead.

## Quick Workflow

1. Fit `fect(Y ~ D + X, data, index = c("unit", "time"), method = ...)` with
   `method = "fe"` (two-way FE imputation), `"ife"`, or `"mc"`.
2. Set `se = TRUE` for bootstrap inference, and `parallel = FALSE` for small jobs.
3. Read `est.avg` (overall ATT), `est.att` (by period relative to onset), and
   `est.att.off` (after treatment switches off).
4. Test assumptions: `placeboTest = TRUE`, `carryoverTest = TRUE`, and the
   pre-trend tests in `test.out`; plot with `plot(out, type = ...)`.

## Layer 5 Source (GitHub)

- **Repo**: [xuyiqing/fect](https://github.com/xuyiqing/fect)
- **Guide**: Liu, Wang, and Xu (2024), "A Practical Guide to Counterfactual
  Estimators for Causal Inference with Time-Series Cross-Sectional Data" (AJPS).

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R fect
Rscript scripts/package-doc.R fect fect
Rscript scripts/package-doc.R fect fect_sens
```

The first command lists help topics and aliases from your installed version.
The others read one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly. Without a local
installation, read the reference manual for the version you plan to install on
[CRAN](https://cran.r-project.org/package=fect).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

`fect`'s simulated panel, in which 99 units switch treatment off at least once.

```r
library(fect)
data(fect)   # loads simdata, hh2019, turnout, and other examples

out <- fect(Y ~ D + X1 + X2, data = simdata, index = c("id", "time"),
            method = "fe", force = "two-way", se = TRUE, nboots = 200,
            parallel = FALSE, seed = 123)
out$est.avg                       # overall ATT with bootstrap SE and CI
head(out$est.att)                 # by period relative to treatment onset
plot(out, type = "gap")           # event-study style plot

# Placebo test: pretend treatment started 2 periods earlier
pl <- fect(Y ~ D + X1 + X2, data = simdata, index = c("id", "time"),
           method = "fe", force = "two-way", se = TRUE, nboots = 200,
           parallel = FALSE, seed = 123,
           placeboTest = TRUE, placebo.period = c(-2, 0))
pl$est.placebo

# Carryover test: do effects persist 1-3 periods after switch-off?
co <- fect(Y ~ D + X1 + X2, data = simdata, index = c("id", "time"),
           method = "fe", force = "two-way", se = TRUE, nboots = 200,
           parallel = FALSE, seed = 123,
           carryoverTest = TRUE, carryover.period = c(1, 3))
co$est.carryover

# Interactive fixed effects with the number of factors chosen by cross-validation
ife <- fect(Y ~ D + X1 + X2, data = simdata, index = c("id", "time"),
            method = "ife", force = "two-way", CV = TRUE, r = c(0, 5),
            se = FALSE, parallel = FALSE, seed = 123)
ife$r.cv
```

A significant placebo effect, as in this simulated example, signals that the
`"fe"` model does not fit the pre-treatment data; compare `"ife"` or `"mc"`.

## Reading Strategy

- Use this file to pick the imputation method and the assumption tests.
- Use installed help for the many optional arguments.
- Use `fect-additional.md` before running `fect_sens()` or comparing with `gsynth`.
