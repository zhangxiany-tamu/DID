# triplediff: Quick Start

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

- Start here to decide whether a triple-difference (DDD) design fits.
- For current arguments, use [installed help](#installed-help-topics).
- For coding rules, clustering, and version notes, read `triplediff-additional.md`.

## When To Use

- Treatment is enabled at the group level (for example, a state policy) but
  only an eligible partition within each group can take it up (for example,
  one age group or sector).
- Parallel trends between treated and comparison groups is doubtful, but the
  gap between eligible and ineligible units would have trended in parallel.
- Two periods, or staggered enabling dates with never-treated or
  not-yet-treated comparison groups.

## Quick Workflow

1. Code `gname` as the enabling period (0 or `Inf` for never-enabled groups,
   never `NA`) and `pname` as a 0/1 eligibility indicator.
2. Fit group-time effects with `ddd()`; choose `control_group`,
   `base_period`, `est_method`, and covariates (`xformla`).
3. Aggregate with `agg_ddd(type = "simple" | "eventstudy" | "group" | "calendar")`.
4. For clustered inference, pass `cluster =` to `ddd()` itself.

## Layer 5 Source (GitHub)

- **Repo**: [marcelortizv/triplediff](https://github.com/marcelortizv/triplediff)
- **Method**: Ortiz-Villavicencio and Sant'Anna (2025), doubly robust DDD.

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R triplediff
Rscript scripts/package-doc.R triplediff ddd
Rscript scripts/package-doc.R triplediff agg_ddd
```

The first command lists help topics and aliases from your installed version.
The others read one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly. Without a local
installation, read the reference manual for the version you plan to install on
[CRAN](https://cran.r-project.org/package=triplediff).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

Staggered DDD on the package's simulated data (cohorts 2 and 3, never-enabled
groups coded 0).

```r
library(triplediff)

set.seed(1234)
dat <- gen_dgp_mult_periods(size = 1000, dgp_type = 1)[["data"]]

out <- ddd(
  yname = "y", tname = "time", idname = "id", gname = "state",
  pname = "partition", xformla = ~ cov1 + cov2 + cov3 + cov4,
  data = dat, control_group = "nevertreated", base_period = "universal",
  est_method = "dr", cluster = "cluster"
)
summary(out)                       # ATT(g,t) table

es <- agg_ddd(out, type = "eventstudy", cluster = "cluster")
summary(es)                        # event study; e = -1 is normalized to 0
data.frame(e = es$aggte_ddd$egt, att = es$aggte_ddd$att.egt,
           se = es$aggte_ddd$se.egt)

summary(agg_ddd(out, type = "simple", cluster = "cluster"))  # overall ATT
```

## Reading Strategy

- Use this file to confirm the DDD structure (group enabling plus eligibility).
- Use installed help for arguments and aggregation options.
- Use `triplediff-additional.md` before clustering or with unbalanced data.
