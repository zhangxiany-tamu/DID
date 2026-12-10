# contdid: Quick Start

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

- Start here to decide whether a continuous-dose design fits `contdid`.
- For current arguments, use [installed help](#installed-help-topics).
- For limitations and version notes, read `contdid-additional.md`.

## When To Use

- Units start untreated and, at their adoption date, receive a dose that then
  stays fixed (single or staggered adoption).
- Some units are never treated or not yet treated, so they can serve as the
  comparison group.
- You want dose-response effects: `ATT(d)` (level) or `ACRT(d)` (slope), or an
  event study of either.

Use `DIDmultiplegtDYN` with `continuous =` when doses change repeatedly or every
unit starts at a different nonzero dose, and `DIDHAD` when no unit stays untreated.

## Quick Workflow

1. Code `gname` as the adoption period and 0 for never-treated units. Keep
   `dname` constant within each unit: it is the dose received after adoption.
2. Call `cont_did()` with `target_parameter = "level"` (ATT) or `"slope"` (ACRT)
   and `aggregation = "dose"` or `"eventstudy"`.
3. Fix the spline flexibility (`degree`, `num_knots`) before looking at results.
4. Read results with `summary()` and plot them with `ggcont_did()`.

## Layer 5 Source (GitHub)

- **Repo**: [bcallaway11/contdid](https://github.com/bcallaway11/contdid)
- **Backend**: [bcallaway11/ptetools](https://github.com/bcallaway11/ptetools)
  supplies the group-time machinery and the result classes.

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R contdid
Rscript scripts/package-doc.R contdid cont_did
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly. Without a local
installation, read the reference manual for the version you plan to install on
[CRAN](https://cran.r-project.org/package=contdid).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

Simulated staggered adoption with a uniform dose (the package's own example data).

```r
library(contdid)

set.seed(1234)
df <- simulate_contdid_data(n = 1000, num_time_periods = 4, num_groups = 4,
                            dose_linear_effect = 0, dose_quadratic_effect = 0)

# Dose response: ATT(d) and ACRT(d), averaged over timing groups and periods
dose_res <- cont_did(
  yname = "Y", tname = "time_period", idname = "id", dname = "D", gname = "G",
  data = df, target_parameter = "slope", aggregation = "dose",
  control_group = "notyettreated", degree = 3, num_knots = 1,
  biters = 100, cband = TRUE
)
summary(dose_res)            # overall ATT and ACRT
ggcont_did(dose_res, type = "acrt")

# Event study of the level effect (equivalent to binarizing the treatment)
es_res <- cont_did(
  yname = "Y", tname = "time_period", idname = "id", dname = "D", gname = "G",
  data = df, target_parameter = "level", aggregation = "eventstudy",
  control_group = "notyettreated", biters = 100, cband = TRUE
)
summary(es_res)
ggcont_did(es_res)
```

## Reading Strategy

- Use this file to check the design fit and the two target parameters.
- Use installed help for arguments; its prose and formals can disagree (see the notes).
- Use `contdid-additional.md` for unsupported options and version requirements.
