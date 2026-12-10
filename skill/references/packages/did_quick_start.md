# did: Quick Start

## Contents

- [How To Use This File](#how-to-use-this-file)
- [Quick Workflow](#quick-workflow)
- [Repository Highlights (From Additional Notes)](#repository-highlights-from-additional-notes)
- [Layer 5 Source (GitHub)](#layer-5-source-github)
- [Installed Help Topics](#installed-help-topics)
- [Common Use Case Example](#common-use-case-example)
- [Reading Strategy](#reading-strategy)

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## How To Use This File

- Start here for package orientation and function selection.
- For current arguments and package examples, use [installed help](#installed-help-topics).
- For repository-derived implementation tips and caveats, read `did-additional.md`.

## Quick Workflow

1. Estimate ATT(g,t) with `att_gt(...)`. Defaults: `control_group = "nevertreated"`, `base_period = "varying"`, multiplier-bootstrap standard errors with simultaneous bands (call `set.seed()` first). Code never-treated units as `0`.
2. Aggregate with `aggte(...)` (`dynamic`, `group`, `calendar`, `simple`).
3. Plot/report with `ggdid(...)` and summary helpers.
4. For pretrends or HonestDiD, use `base_period = "universal"` and the influence-function covariance from `did-step-5-sensitivity-inference.md`, not `diag(se^2)`.

## Repository Highlights (From Additional Notes)

- The GitHub repo has an `R/honest_did/` bridge (`honest_did.AGGTEobj`), but did 2.3.0 does not ship it. HonestDiD 0.2.6 has the same method internally (`HonestDiD:::honest_did`); it stops unless `base_period = "universal"` and targets one event time.
- `conditional_did_pretest()` fails on its own documented example in did 2.3.0; do not rely on it.
- `clustervars` takes one column name. `did` 2.5.0 and later cluster with or without the bootstrap; earlier versions need `bstrap = TRUE`.
- `att_gt()` drops units with a missing period unless `allow_unbalanced_panel = TRUE`, which switches to noisier repeated cross-section estimators.
- Test suite is broad: point estimates, inference, pretest behavior, simulation consistency, and user bug regressions.

## Layer 5 Source (GitHub)

- **Repo**: [bcallaway11/did](https://github.com/bcallaway11/did)
- **Key files**: `R/att_gt.R`, `R/aggte.R`, `R/conditional_did_pretest.R`, `R/honest_did/honest_did.R` (GitHub only; not in did 2.3.0)

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R did
Rscript scripts/package-doc.R did att_gt
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly.

Without a local installation, read the reference manual for the version you
plan to install on [CRAN](https://cran.r-project.org/package=did).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

This example estimates group-time average treatment effects using county-level teen employment data with staggered minimum wage adoption, then aggregates to an event study and an overall ATT. The package default compares with never-treated units; the example uses `control_group = "notyettreated"`, which also uses units not yet treated (helpful when never-treated units are few, but parallel trends must then hold for them too).

```r
library(did)
data(mpdta)

# Estimate group-time ATTs (bootstrap standard errors: fix the seed)
set.seed(20260101)
out <- att_gt(
  yname = "lemp",
  gname = "first.treat",
  idname = "countyreal",
  tname = "year",
  xformla = ~1,
  data = mpdta,
  est_method = "dr",                       # doubly robust (default)
  control_group = "notyettreated"          # default is "nevertreated"
)

# View group-time ATT estimates
summary(out)

# Plot group-time effects
ggdid(out, ylim = c(-.25, .1))

# Aggregate to event study (most common reporting format)
es <- aggte(out, type = "dynamic")
summary(es)
ggdid(es)

# Simple weighted ATT (single number summary)
simple <- aggte(out, type = "simple")
cat(sprintf("Overall ATT: %.4f (SE: %.4f)\n", simple$overall.att, simple$overall.se))

# Group-specific effects
group_effects <- aggte(out, type = "group")
summary(group_effects)
```

## Reading Strategy

- Use this quick-start file to choose the right function first.
- Look up the needed topic using the installed-help commands above.
- Use `did-additional.md` for implementation caveats and repository-derived gotchas.
