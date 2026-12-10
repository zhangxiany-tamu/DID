# HonestDiD: Quick Start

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
- For repository-derived implementation tips and caveats, read `HonestDiD-additional.md`.

## Quick Workflow

1. Prepare the event-study coefficients `betahat` without the reference period (pre-periods first), their full covariance `sigma` (not `diag(se^2)`), and the pre/post period counts. For CS, use a universal base period and the influence-function covariance; for SA, `HonestDiD:::sunab_beta_vcv()` (Step 5 guide).
2. Choose the target `l_vec`. The default `basisVector(1, numPostPeriods)` is the first post-period coefficient only; for the average of the effects at e >= 0, pass `l_vec` explicitly.
3. Run `createSensitivityResults_relativeMagnitudes(...)` over a grid of M̄ values (`Mbarvec = NULL` gives 10 values from 0 to 2) and `constructOriginalCS(...)` with the same `l_vec`.
4. Report the robust intervals and the breakdown value: the largest M̄ whose robust CI excludes zero (0 if the original CI covers zero). Method names are case-sensitive: `"C-LF"`, `"FLCI"`, `"Conditional"`, `"C-F"`.

## Repository Highlights (From Additional Notes)

- The repo implements multiple restriction families (RM/RMB/RMM/SD/SDM/SDRM/SDRMB/SDRMM) as separate computational paths.
- `sunab_beta_vcv()` (for `fixest::sunab` models) is internal: call it as `HonestDiD:::sunab_beta_vcv()`.
- `honest_did()` and its method for `did::aggte()` event studies are internal as well (`HonestDiD:::honest_did`). The method stops with "Use a universal base period for honest_did" on a varying base and targets one event time (`e = 0` by default); the skill builds `betahat` and `sigma` explicitly instead.
- Sensitivity plotting and CI construction are centralized in `sensitivityresults.R` with reusable helpers.

## Layer 5 Source (GitHub)

- **Repo**: [asheshrambachan/HonestDiD](https://github.com/asheshrambachan/HonestDiD)
- **Key files**: `R/sensitivityresults.R`, `R/honest_sunab.R` (sunab_beta_vcv), `R/honest_did.R`, `R/flci.R`

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R HonestDiD
Rscript scripts/package-doc.R HonestDiD constructOriginalCS
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly.

Without a local installation, read the reference manual for the version you
plan to install on [CRAN](https://cran.r-project.org/package=HonestDiD).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

### Example 1: Callaway-Sant'Anna event study on `mpdta`

The full covariance comes from the influence function of a universal-base event study; the target is the average of the effects at e = 0, ..., 3.

```r
library(did)
library(HonestDiD)

data(mpdta)
cs_out <- att_gt(yname = "lemp", tname = "year", idname = "countyreal",
                 gname = "first.treat", data = mpdta,
                 control_group = "notyettreated", base_period = "universal",
                 bstrap = FALSE, cband = FALSE)
es <- aggte(cs_out, type = "dynamic", bstrap = FALSE, cband = FALSE)

# Full covariance from the influence function; drop the reference e = -1
inf  <- es$inf.function$dynamic.inf.func.e
V    <- crossprod(inf) / nrow(inf)^2
keep <- es$egt != -1
betahat <- es$att.egt[keep]
sigma   <- V[keep, keep]
tVec    <- es$egt[keep]                 # -4 -3 -2 0 1 2 3
numPrePeriods  <- sum(tVec < -1)        # 3
numPostPeriods <- sum(tVec > -1)        # 4
l_avg <- rep(1 / numPostPeriods, numPostPeriods)   # average of e = 0..3

rm_results <- createSensitivityResults_relativeMagnitudes(
  betahat = betahat, sigma = sigma,
  numPrePeriods = numPrePeriods, numPostPeriods = numPostPeriods,
  Mbarvec = c(0, 0.5, 1, 1.5, 2), l_vec = l_avg)
original_cs <- constructOriginalCS(
  betahat = betahat, sigma = sigma,
  numPrePeriods = numPrePeriods, numPostPeriods = numPostPeriods,
  l_vec = l_avg)
original_cs   # [-0.116, -0.039]
rm_results    # Mbar = 0.5: [-0.154, 0.002], so the breakdown is below 0.5

createSensitivityPlot_relativeMagnitudes(rm_results, original_cs)
```

The robust CI already covers zero at M̄ = 0.5; the bisection in Step 5 puts the breakdown at 0.48. The run takes about 10-15 seconds. The bundled `LWdata_EventStudy` (Lovenheim & Willen 2019) is a larger example: 9 pre-period and 23 post-period coefficients with reference period -2, and about 25-30 seconds per M̄ value.

### Example 2: Extracting betahat/sigma from fixest::sunab

`sunab()` models have coefficient and covariance vectors of different lengths; `sunab_beta_vcv()` returns matched event-time coefficients and covariance.

```r
library(fixest)
library(HonestDiD)

# Fit a Sun-Abraham event study (never-treated coded 10000, outside the sample).
# fixest warns that the clustered VCOV was not positive semi-definite and was fixed.
data(base_stagg)
sa <- feols(y ~ sunab(year_treated, year) | id + year,
            data = base_stagg, cluster = ~id)

# sunab_beta_vcv() is not exported; ::: is required and may break in a
# future HonestDiD version.
sa_extract <- HonestDiD:::sunab_beta_vcv(sa)
betahat <- as.numeric(sa_extract$beta)   # convert Nx1 matrix to vector
sigma   <- sa_extract$sigma
cohorts <- sa_extract$cohorts            # relative times -9..8, without -1

# Keep e = -5..5: fewer pre-periods make relative magnitudes faster
keep    <- cohorts >= -5 & cohorts <= 5
betahat <- betahat[keep]
sigma   <- sigma[keep, keep]
cohorts <- cohorts[keep]
numPrePeriods  <- sum(cohorts < 0)       # 4
numPostPeriods <- sum(cohorts >= 0)      # 6
l_first <- basisVector(1, numPostPeriods)   # target: the effect at e = 0

sens <- createSensitivityResults_relativeMagnitudes(
  betahat = betahat, sigma = sigma,
  numPrePeriods = numPrePeriods, numPostPeriods = numPostPeriods,
  Mbarvec = seq(0.5, 2, by = 0.5), l_vec = l_first)
orig <- constructOriginalCS(
  betahat = betahat, sigma = sigma,
  numPrePeriods = numPrePeriods, numPostPeriods = numPostPeriods,
  l_vec = l_first)
orig   # [-5.86, -4.23]
sens   # Mbar = 2: [-8.03, -2.15], so the breakdown is at least 2

createSensitivityPlot_relativeMagnitudes(sens, orig)
```

## Reading Strategy

- Use this quick-start file to choose the right function first.
- Look up the needed topic using the installed-help commands above.
- Use `HonestDiD-additional.md` for implementation caveats and repository-derived gotchas.
