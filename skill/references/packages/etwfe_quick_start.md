# etwfe: Quick Start

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## How To Use This File

- Start here for Wooldridge's extended TWFE with a staggered, absorbing,
  binary treatment. It does not handle treatments that switch off; use
  `DIDmultiplegtDYN` or `fect` for those.
- For current arguments, use [installed help](#installed-help-topics).
- For workflow notes, read `etwfe-additional.md`.

## Quick Workflow

1. Code `gvar` as the first treated period, with never-treated units as 0 or
   `Inf` (not `NA`, which errors).
2. Estimate with `etwfe(fml, tvar, gvar, data, ...)`. The default comparison
   group is `cgroup = "notyet"`, which yields post-treatment effects only. Use
   `cgroup = "never"` to estimate pre-treatment leads.
3. Recover effects with `emfx(type = "simple" | "group" | "calendar" | "event")`.
4. Plot event studies with `plot()` on the `emfx` result.

## Layer 5 Source (GitHub)

- **Repo**: [grantmcdermott/etwfe](https://github.com/grantmcdermott/etwfe)
- **Key files**: `R/etwfe.R`, `R/emfx.R`, `R/plot.R`

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R etwfe
Rscript scripts/package-doc.R etwfe etwfe
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly. Without a local
installation, read the reference manual for the version you plan to install on
[CRAN](https://cran.r-project.org/package=etwfe).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

Minimum wages and teen employment (`mpdta` from the `did` package; never-treated
counties have `first.treat = 0`).

```r
library(etwfe)

data("mpdta", package = "did")

# cgroup = "never" adds pre-treatment leads (e = -4 ... -1; -1 is the reference)
mod <- etwfe(
  fml = lemp ~ lpop,           # outcome ~ controls
  tvar = year,
  gvar = first.treat,
  data = mpdta,
  cgroup = "never",
  vcov = ~countyreal           # cluster by county
)

emfx(mod, type = "simple")     # overall ATT
event <- emfx(mod, type = "event")
event                          # leads and lags
plot(event)

# Default cgroup = "notyet": post-treatment event times (0-3) only
mod_notyet <- etwfe(lemp ~ lpop, tvar = year, gvar = first.treat,
                    data = mpdta, vcov = ~countyreal)
emfx(mod_notyet, type = "event")
```

## Reading Strategy

- Use this file to choose the comparison group and effect aggregation.
- Use installed help for current arguments (`ivar`, `xvar`, `fe`, `family`).
- Use source references for fixed-effect and VCOV behavior checks.
