# DIDmultiplegtDYN: Quick Start

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## Contents

- [How To Use This File](#how-to-use-this-file)
- [Quick Workflow](#quick-workflow)
- [Layer 5 Source (GitHub)](#layer-5-source-github)
- [Installed Help Topics](#installed-help-topics)
- [Common Use Case Example](#common-use-case-example)
- [Continuous Period-One Treatment](#continuous-period-one-treatment)
- [Reading Strategy](#reading-strategy)

## How To Use This File

- Start here for binary, discrete, or continuous treatments that may switch on
  and off or change size several times, including staggered absorbing designs.
- For current arguments, use [installed help](#installed-help-topics).
- For version notes and inference caveats, read `DIDmultiplegtDYN-additional.md`.

## Quick Workflow

1. Call `did_multiplegt_dyn(df, outcome, group, time, treatment, effects, placebo)`
   directly; `DIDmultiplegt::did_multiplegt(mode = "dyn")` only forwards here.
2. If every group starts at a different treatment level (a continuous
   period-one dose), add `continuous = <polynomial order>`.
3. Check placebos and the joint tests before interpreting effects.
4. Read `result$results` (tables) and `result$plot` (a `ggplot`).

## Layer 5 Source (GitHub)

- **Repo**: [Credible-Answers/did_multiplegt_dyn](https://github.com/Credible-Answers/did_multiplegt_dyn)
  (the help page also lists `chaisemartinPackages/did_multiplegt_dyn`)
- **Key files**: `R/R/did_multiplegt_dyn.R`, `R/R/did_multiplegt_bootstrap.R`, `R/R/did_multiplegt_dyn_design.R`

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R DIDmultiplegtDYN
Rscript scripts/package-doc.R DIDmultiplegtDYN did_multiplegt_dyn
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly. Without a local
installation, read the reference manual for the version you plan to install on
[CRAN](https://cran.r-project.org/package=DIDmultiplegtDYN).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

Banking deregulation (Favara and Imbs 2015), a discrete treatment that increases
over time.

```r
# Version 2.3.0 needs polars attached; otherwise it fails with
# "object 'pl' not found".
library(polars)
library(DIDmultiplegtDYN)

data(favara_imbs)

result <- did_multiplegt_dyn(
  df = favara_imbs,
  outcome = "Dl_vloans_b",      # change in log loan volume
  group = "county",
  time = "year",
  treatment = "inter_bra",      # interstate branching deregulation index
  effects = 8,
  placebo = 3,
  cluster = "state_n",
  graph_off = TRUE
)
summary(result)
result$results$Effects          # matrix of event-study effects
result$plot                     # ggplot event-study graph
```

## Continuous Period-One Treatment

When all groups start at different doses, no two groups share a baseline and the
command stops with "Design Restriction 1 ... is not satisfied". `continuous = 1`
models the status-quo outcome evolution as linear in the period-one dose.

```r
library(polars)
library(DIDmultiplegtDYN)

set.seed(42)
G <- 400
d0 <- runif(G)                                   # distinct period-one doses
switch_at <- ifelse(runif(G) < 0.5, sample(4:7, G, replace = TRUE), Inf)
df <- expand.grid(g = 1:G, t = 1:8)
df$d <- d0[df$g] + (df$t >= switch_at[df$g])     # half the groups add 1 unit
df$y <- rnorm(G)[df$g] + 0.2 * df$t + 0.5 * d0[df$g] * df$t + 1.5 * df$d +
  rnorm(nrow(df))

res <- did_multiplegt_dyn(df = df, outcome = "y", group = "g", time = "t",
                          treatment = "d", effects = 3, placebo = 2,
                          continuous = 1, graph_off = TRUE)
summary(res)   # effects near the true 1.5; placebos near 0
```

With `continuous`, analytic variances can be liberal; the help recommends
`bootstrap = <replications>`. On this 3,200-row panel, 50 bootstrap
replications took about 3 minutes.

## Reading Strategy

- Use this file to pick core options quickly.
- Use installed help for the full option list (`controls`, `trends_lin`, `by`, ...).
- Use `DIDmultiplegtDYN-additional.md` when versions or inference choices matter.
