# bacondecomp: Quick Start

Read this file first for the workflow and examples. Use installed help for version-specific arguments and available topics.

## How To Use This File

- Start here for package orientation and function selection.
- For current arguments and package examples, use [installed help](#installed-help-topics).
- For repository-derived implementation and testing notes, read `bacondecomp-additional.md`.

## Quick Workflow

1. Use a balanced panel with a binary treatment and no missing values; `bacon()` needs all three.
2. Pass only the columns you need. A data column named `id` or `treat_time` collides with columns `bacon()` creates ("'by' must specify a uniquely valid column", "missing value where TRUE/FALSE needed").
3. Run `bacon(y ~ D, data, id_var, time_var)` and sum the weights by comparison type.
4. "Later vs Earlier Treated" and "Later vs Always Treated" use already-treated units as controls (forbidden comparisons); "Treated vs Untreated" and "Earlier vs Later Treated" are clean. A large forbidden share means TWFE can be biased when effects change over time ([Step 2 thresholds](../did-step-2-diagnostics.md#severity-thresholds)).
5. Use the decomposition as a diagnostic before choosing an estimator.

## Layer 5 Source (GitHub)

- **Repo**: [evanjflack/bacondecomp](https://github.com/evanjflack/bacondecomp)
- **Key files**: `R/bacon.R`, `R/data.R`

## Installed Help Topics

From the installed skill directory (the `skill/` directory in this repository):

```bash
Rscript scripts/package-doc.R bacondecomp
Rscript scripts/package-doc.R bacondecomp bacon
```

The first command lists help topics and aliases from your installed version.
The second reads one topic with its version, library path, and recorded Git SHA.
Use `--lib /path/to/R/library` to select a library explicitly.

Without a local installation, read the reference manual for the version you
plan to install on [CRAN](https://cran.r-project.org/package=bacondecomp).
See the [package index](../package-index.md) for the supported inventory and
[package maintenance guide](../../PACKAGE_MAINTENANCE.md) for version checks.

## Common Use Case Example

This example demonstrates the Goodman-Bacon decomposition for a two-way fixed effects model using the bundled education reform data (a balanced panel of 520 state-cohort rows). The key diagnostic output is the **weight share by comparison type**: if the forbidden comparisons carry substantial weight, the TWFE estimate may be biased.

```r
library(bacondecomp)

# Run the bacon decomposition
df_bacon <- bacon(incearn_ln ~ reform_math,
                  data = bacondecomp::math_reform,
                  id_var = "state",
                  time_var = "class")

# KEY DIAGNOSTIC: Summarize weight share by comparison type
weight_summary <- aggregate(weight ~ type, data = df_bacon, FUN = sum)
weight_summary$pct <- round(100 * weight_summary$weight, 1)
print(weight_summary)
# Treated vs Untreated 88.4%, Earlier vs Later Treated 6.4% (clean);
# Later vs Earlier Treated 5.3% (forbidden: already-treated controls)

forbidden <- c("Later vs Earlier Treated", "Later vs Always Treated")
forbidden_share <- sum(df_bacon$weight[df_bacon$type %in% forbidden])
cat(sprintf("Forbidden-comparison weight: %.1f%%\n", 100 * forbidden_share))   # 5.3%

# Weighted average estimate by type
for (i in seq_len(nrow(weight_summary))) {
  typ <- weight_summary$type[i]
  sub <- df_bacon[df_bacon$type == typ, ]
  wavg <- weighted.mean(sub$estimate, sub$weight)
  cat(sprintf("  %s: estimate = %.4f (weight = %.1f%%)\n",
              typ, wavg, weight_summary$pct[i]))
}

# Overall TWFE estimate (for comparison)
twfe_est <- weighted.mean(df_bacon$estimate, df_bacon$weight)
cat(sprintf("Overall TWFE estimate: %.4f\n", twfe_est))   # 0.0025, the TWFE coefficient

# Visualize the decomposition
library(ggplot2)
ggplot(df_bacon) +
  aes(x = weight, y = estimate, shape = factor(type)) +
  geom_point() +
  geom_hline(yintercept = 0) +
  theme_minimal() +
  labs(x = "Weight", y = "2x2 DiD Estimate", shape = "Comparison Type",
       title = "Goodman-Bacon Decomposition of TWFE")
```

## Reading Strategy

- Start with `bacon` usage here.
- Use installed help for current arguments.
- Use repo tests to verify decomposition behavior in edge cases.
