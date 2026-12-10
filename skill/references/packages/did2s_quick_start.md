# did2s: Quick Start

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## How To Use This File

- Start here for package orientation and function selection.
- For current arguments and package examples, use [installed help](#installed-help-topics).
- For repository-derived caveats and HonestDiD integration notes, read `did2s-additional.md`.

## Quick Workflow

1. Pass an explicit indicator for "treated in this period" as `treatment`. An ever-treated flag such as `mpdta$treat` is wrong.
2. Estimate the static ATT with `second_stage = ~ i(treat, ref = FALSE)` and the event study with `~ i(rel_year, ref = c(-1, Inf))`. `event_study(...)` runs several estimators at once.
3. Compare `nobs()` with the number of rows. With fixest's default `fixef.rm`, did2s can drop units: on `mpdta` it keeps 2,400 of 2,500 rows (ATT -0.0337 instead of -0.0477). Run it with `fixef.rm = "none"`, as `did2s_keep_all()` does in [Step 3](../did-step-3-estimation.md#keep-every-fixed-effect).
4. Pre-period coefficients are not comparable placebo estimates: the first stage uses the treated units' pre-treatment observations, so their residuals are mechanically small. Use a CS or SA event study for pre-trend power and HonestDiD (Steps 4-5). If you use did2s coefficients with `vcov(es)`, match them by name and keep the off-diagonal covariances.
5. Use `gen_data(...)` and the bundled datasets for smoke tests.

## Layer 5 Source (GitHub)

- **Repo**: [kylebutts/did2s](https://github.com/kylebutts/did2s)
- **Key files**: `R/did2s.R`, `R/event_study.R`, `R/gen_data.R`, `R/honest_did.R`

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R did2s
Rscript scripts/package-doc.R did2s did2s
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly.

Without a local installation, read the reference manual for the version you
plan to install on [CRAN](https://cran.r-project.org/package=did2s).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

This example demonstrates the two-stage difference-in-differences estimator for both static and event-study specifications using simulated heterogeneous treatment effect data.

```r
library(did2s)
data("df_het", package = "did2s")

# Static treatment effect estimate
static <- did2s(
  df_het,
  yname = "dep_var",
  first_stage = ~ 0 | unit + year,
  second_stage = ~ i(treat, ref = FALSE),
  treatment = "treat",
  cluster_var = "state"
)

fixest::etable(static)   # treat::TRUE 2.230, 46,500 observations

# Event study specification
es <- did2s(
  df_het,
  yname = "dep_var",
  first_stage = ~ 0 | unit + year,
  second_stage = ~ i(rel_year, ref = c(-1, Inf)),
  treatment = "treat",
  cluster_var = "state"
)

# Plot event study results
fixest::iplot(es,
  main = "Event study: Staggered treatment",
  xlab = "Relative time to treatment",
  col = "steelblue",
  ref.line = -0.5,
  drop = "Inf"
)
```

## Reading Strategy

- Use this file to choose the function quickly.
- Use installed help for current arguments.
- Use `did2s-additional.md` and source files for implementation-level debugging.
