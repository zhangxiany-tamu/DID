# gsynth: Quick Start

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## How To Use This File

- Start here for generalized synthetic control with an absorbing treatment.
- `gsynth()` is a thin wrapper around `fect::fect(method = "gsynth")`. For
  reversible treatment, or to choose among imputation methods, use `fect`.
- For defaults and version notes, read `gsynth-additional.md`.

## Quick Workflow

1. Check that treatment never switches off: `gsynth()` stops with "Gsynth can't
   be used when treatments have reversals." Use `fect()` if it does.
2. Estimate with `gsynth(Y ~ D + X, data, index = c("unit", "time"), ...)`.
   Set `force`, `r`, and `se` explicitly; the defaults are `force = "unit"`,
   `r = 0`, and `se = FALSE`.
3. Choose the number of factors with `CV = TRUE` (the default) over a range `r = c(0, 5)`.
4. Plot with `plot(out)` and `plot(out, type = "counterfactual")`.

## Layer 5 Source (GitHub)

- **Repo**: [xuyiqing/gsynth](https://github.com/xuyiqing/gsynth)
- **Engine**: [xuyiqing/fect](https://github.com/xuyiqing/fect) does the estimation.

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R gsynth
Rscript scripts/package-doc.R gsynth gsynth
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly. Without a local
installation, read the reference manual for the version you plan to install on
[CRAN](https://cran.r-project.org/package=gsynth).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

Interactive fixed effects with cross-validated factors on the package's
simulated data (no treatment reversals).

```r
library(gsynth)

data(gsynth)   # loads simdata and turnout

out <- gsynth(
  Y ~ D + X1 + X2, data = simdata, index = c("id", "time"),
  force = "two-way",             # default is "unit"
  r = c(0, 5), CV = TRUE,        # choose 0-5 factors by cross-validation
  se = TRUE,                     # default is FALSE
  inference = "parametric",      # default for the IFE estimator without EM
  nboots = 200, parallel = FALSE, seed = 2139
)
print(out)
out$r.cv                         # selected number of factors
plot(out)                        # gap plot
plot(out, type = "counterfactual")
```

## Reading Strategy

- Use this file to confirm that the treatment is absorbing and to set defaults.
- Use installed help for current arguments.
- Use the `fect` quick start for reversible treatment and assumption tests.
