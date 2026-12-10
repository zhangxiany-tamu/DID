# DIDmultiplegt: Quick Start

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## How To Use This File

- Start here if existing code calls `did_multiplegt()`.
- For new work, call `DIDmultiplegtDYN::did_multiplegt_dyn()` (or
  `DIDHAD::did_had()`) directly; see their quick starts.
- For migration notes from the removed API, read `DIDmultiplegt-additional.md`.

## Quick Workflow

1. Since 2.0.0, `did_multiplegt(mode, ...)` only dispatches:
   `mode = "dyn"` calls `did_multiplegt_dyn()`, `mode = "had"` calls
   `DIDHAD::did_had()`, and `mode = "old"` calls `did_multiplegt_old()`.
2. There is no `estimator` argument and no `"stat"` mode; `mode` is required.
3. Pass the target function's arguments (`outcome`, `group`, `time`,
   `treatment`, ...) through `...`.
4. Use `wagepan_mgt` (not `wagepan`) for quick tests; the graph is `result$plot`.

## Layer 5 Source (GitHub)

- **Repo**: [Credible-Answers/did_multiplegt](https://github.com/Credible-Answers/did_multiplegt)
- **Backends**: [did_multiplegt_dyn](https://github.com/Credible-Answers/did_multiplegt_dyn)
  and [did_had](https://github.com/chaisemartinPackages/did_had)

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R DIDmultiplegt
Rscript scripts/package-doc.R DIDmultiplegt did_multiplegt
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly. Without a local
installation, read the reference manual for the version you plan to install on
[CRAN](https://cran.r-project.org/package=DIDmultiplegt).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

Union membership and wages (Vella and Verbeek 1998), a binary treatment that
switches on and off.

```r
# DIDmultiplegtDYN 2.3.0 needs polars attached; otherwise it fails with
# "object 'pl' not found".
library(polars)
library(DIDmultiplegt)

data("wagepan_mgt", package = "DIDmultiplegt")

result <- did_multiplegt(
  mode = "dyn",             # same as DIDmultiplegtDYN::did_multiplegt_dyn()
  df = wagepan_mgt,
  outcome = "lwage", group = "nr", time = "year", treatment = "union",
  effects = 5, placebo = 2, cluster = "nr",
  graph_off = TRUE
)
summary(result)
result$plot                 # ggplot event-study graph
```

## Reading Strategy

- Treat this package as a dispatcher; read the backend's quick start for options.
- Use installed help for the modes available in your version.
- Use `DIDmultiplegt-additional.md` when updating code written for 1.x.
