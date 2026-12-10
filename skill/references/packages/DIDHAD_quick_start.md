# DIDHAD: Quick Start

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

- Start here for heterogeneous adoption designs in which no unit stays untreated.
- For current arguments, use [installed help](#installed-help-topics).
- For interpretation and version notes, read `DIDHAD-additional.md`.

## When To Use

- Every group is untreated before one common date `F`, then every group
  receives a positive dose from `F` on (no untreated "stayers").
- Some groups receive a dose close to zero ("quasi-untreated" groups), so their
  outcome change can stand in for the untreated counterfactual.
- With variation in adoption dates, use `DIDmultiplegtDYN` instead; with
  untreated units and staggered doses, consider `contdid`.

`DIDmultiplegt::did_multiplegt(mode = "had", ...)` calls the same estimator.

## Quick Workflow

1. Build a panel with one adoption date: treatment 0 before `F`, a positive dose
   from `F` on.
2. Call `did_had(df, outcome, group, time, treatment, effects, placebo)`.
3. Check the quasi-untreated-group (QUG) test in the output: a small p-value
   rejects the presence of groups with doses near zero, and the design fails.
4. Add `yatchew = TRUE` to test linearity of the outcome change in the dose.

## Layer 5 Source (GitHub)

- **Repo**: [chaisemartinPackages/did_had](https://github.com/chaisemartinPackages/did_had)
- **Method**: de Chaisemartin, Ciccia, D'Haultfoeuille, and Knau (2025),
  "Difference-in-Differences Estimators When No Unit Remains Untreated".

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R DIDHAD
Rscript scripts/package-doc.R DIDHAD did_had
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly. Without a local
installation, read the reference manual for the version you plan to install on
[CRAN](https://cran.r-project.org/package=DIDHAD).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

Simulated design: 500 groups, adoption at period 4, uniform doses on (0, 1), and
a true effect of 2 per unit of dose. (The help-page example downloads its data
from GitHub instead.)

```r
library(DIDHAD)

set.seed(2)
G <- 500; F <- 4
dose <- runif(G)                      # dose from period F on; some near 0
df <- expand.grid(g = 1:G, t = 1:6)
df$d <- ifelse(df$t >= F, dose[df$g], 0)
df$y <- rnorm(G)[df$g] + 0.3 * df$t + 2 * df$d + rnorm(nrow(df), sd = 0.5)

res <- did_had(df = df, outcome = "y", group = "g", time = "t", treatment = "d",
               effects = 3, placebo = 2, yatchew = TRUE, graph_off = TRUE)
summary(res)          # effects, QUG test, placebos, Yatchew linearity tests
res$results$resmat    # estimates, SEs, CIs, bandwidths as a matrix
res$plot              # ggplot event-study graph
```

## Reading Strategy

- Use this file to confirm the design (single date, no stayers, doses near zero).
- Use installed help for kernel and bandwidth options.
- Use `DIDHAD-additional.md` to interpret the QUG and Yatchew tests.
