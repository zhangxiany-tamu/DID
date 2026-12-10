# DiD Advanced Methods Reference

## Contents
- [Method Selection Table](#method-selection-table)
- [Package Status (2026-12-09)](#package-status-2026-12-09)
- [1. de Chaisemartin-D'Haultfoeuille Family](#1-de-chaisemartin-dhaultfoeuille-family)
- [2. Counterfactual Estimators (fect) and gsynth](#2-counterfactual-estimators-fect-and-gsynth)
- [3. Synthetic Difference-in-Differences (synthdid)](#3-synthetic-difference-in-differences-synthdid)
- [4. Extended TWFE (etwfe)](#4-extended-twfe-etwfe)
- [5. Continuous Dose with Staggered Adoption (contdid)](#5-continuous-dose-with-staggered-adoption-contdid)
- [6. Triple Differences (triplediff)](#6-triple-differences-triplediff)
- [7. Yatchew Linearity Test (YatchewTest)](#7-yatchew-linearity-test-yatchewtest)
- [Other Packages](#other-packages)
- [Choosing the Right Advanced Method](#choosing-the-right-advanced-method)

Methods for designs outside the binary, absorbing, staggered core: reversible,
non-binary, or continuous treatments; designs without untreated units; triple
differences; synthetic-control hybrids; extended TWFE; and functional-form tests.
Each package has a quick start and notes under `packages/` (see the
[package index](package-index.md)). For arguments, read installed help with
`Rscript scripts/package-doc.R PACKAGE TOPIC` from the skill directory.

## Method Selection Table

| Design | Package | Main call |
|--------|---------|-----------|
| Treatment switches on and off, or is non-binary and changes over time | `DIDmultiplegtDYN` | `did_multiplegt_dyn()`; add `continuous =` when every group starts at a different dose |
| Binary treatment that switches on and off; factor-model counterfactuals | `fect` | `fect(method = "fe" / "ife" / "mc")` |
| One adoption date, every unit gets a dose, some doses near zero (no untreated units) | `DIDHAD` | `did_had()` |
| Units adopt a fixed continuous dose (staggered), some stay untreated | `contdid` | `cont_did()` |
| Treatment enabled by group, taken up only by an eligible subgroup | `triplediff` | `ddd()`, `agg_ddd()` |
| Block adoption with few treated units | `synthdid` | `synthdid_estimate()` |
| Absorbing treatment, interactive fixed effects | `gsynth` (wrapper around `fect`) | `gsynth()` |
| Staggered absorbing treatment with a regression interface | `etwfe` | `etwfe()`, `emfx()` |
| Is the dose-response linear? | `YatchewTest` | `yatchew_test()` |

## Package Status (2026-12-09)

- `DIDmultiplegt` 2.0.0 is a dispatcher, `did_multiplegt(mode = c("dyn", "had", "old"))`,
  with no `estimator` argument. Call `DIDmultiplegtDYN` or `DIDHAD` directly.
- Since 1.3.0, `gsynth` is a thin wrapper around `fect::fect(method = "gsynth")`;
  it refuses reversible treatment.
- `pretrends` and `synthdid` are GitHub-only and dormant since early 2024.
- `staggered` (a P0 estimator) must fix its CRAN check issues before 2027-01-09
  or it will be archived. Keep `did` and `didimputation` comparisons ready; if it
  is archived, install it from GitHub (`jonathandroth/staggered`) and record the commit.
- `did` 2.5.0 and later report clustered standard errors without the bootstrap
  (`clustervars` with `bstrap = FALSE`) and sum the influence function within
  clusters; the MCP and the step guides follow the installed version. `fixest`
  users should skip 0.14.0-0.14.1, whose `vcov()` does not return a plain matrix
  (fixed in 0.14.2).

---

## 1. de Chaisemartin-D'Haultfoeuille Family

These estimators cover the most general treatment paths: non-binary,
non-absorbing (reversible), and continuous treatments, and designs in which no
unit stays untreated.

### When to Use Which

| Package | Function | Use for |
|---------|----------|---------|
| `DIDmultiplegtDYN` | `did_multiplegt_dyn()` | Event studies with binary, discrete, or continuous treatments that may switch on and off or change several times |
| `DIDHAD` | `did_had()` | Heterogeneous adoption: one adoption date, no untreated units, some doses near zero |
| `DIDmultiplegt` | `did_multiplegt(mode = ...)` | Dispatcher only: `"dyn"` calls `did_multiplegt_dyn()`, `"had"` calls `did_had()`, `"old"` keeps the 2020 DID_M estimator for replication |

### DIDmultiplegtDYN

Install with `install.packages("DIDmultiplegtDYN")`. Version 2.3.0 also needs
`polars` attached (`install.packages("polars", repos = "https://rpolars.r-universe.dev")`);
without it, estimation fails with "object 'pl' not found".

```r
library(polars)
library(DIDmultiplegtDYN)

data(favara_imbs)

result <- did_multiplegt_dyn(
  df = favara_imbs, outcome = "Dl_vloans_b", group = "county", time = "year",
  treatment = "inter_bra",           # deregulation index; increases over time
  effects = 8, placebo = 3, cluster = "state_n", graph_off = TRUE
)
summary(result)                      # effects, placebos, joint tests
result$plot                          # ggplot event-study graph
```

**Continuous period-one treatment.** If every group starts at a different dose,
no two groups share a baseline and the command stops with a "Design Restriction 1"
error. `continuous = k` models the status-quo outcome evolution as a degree-k
polynomial in the period-one dose:

```r
library(polars)
library(DIDmultiplegtDYN)

set.seed(42)
G <- 400
d0 <- runif(G)                                   # distinct period-one doses
switch_at <- ifelse(runif(G) < 0.5, sample(4:7, G, replace = TRUE), Inf)
df <- expand.grid(g = 1:G, t = 1:8)
df$d <- d0[df$g] + (df$t >= switch_at[df$g])     # half the groups add 1 unit
df$y <- rnorm(G)[df$g] + 0.2 * df$t + 0.5 * d0[df$g] * df$t + 1.5 * df$d +
  rnorm(nrow(df))

res <- did_multiplegt_dyn(df = df, outcome = "y", group = "g", time = "t",
                          treatment = "d", effects = 3, placebo = 2,
                          continuous = 1, graph_off = TRUE)
summary(res)                                     # effects near the true 1.5
```

With `continuous`, the analytic variance can be liberal; the help recommends
`bootstrap = <replications>` (slow: 50 replications took about 3 minutes here).

### DIDHAD

Use when all groups are untreated before a common date `F` and all receive a
positive dose from `F` on. Groups with doses near zero ("quasi-untreated") stand
in for the untreated counterfactual. The target is a weighted average of slopes
(the effect per unit of dose).

```r
library(DIDHAD)

set.seed(2)
G <- 500; F <- 4
dose <- runif(G)
df <- expand.grid(g = 1:G, t = 1:6)
df$d <- ifelse(df$t >= F, dose[df$g], 0)
df$y <- rnorm(G)[df$g] + 0.3 * df$t + 2 * df$d + rnorm(nrow(df), sd = 0.5)

res <- did_had(df = df, outcome = "y", group = "g", time = "t", treatment = "d",
               effects = 3, placebo = 2, yatchew = TRUE, graph_off = TRUE)
summary(res)
```

Read the quasi-untreated-group (QUG) test first: a small p-value rejects doses
reaching zero, and the design fails. If the Yatchew test does not reject
linearity, an OLS regression of the outcome change on the dose is unbiased for
the same target. With several adoption dates, use `DIDmultiplegtDYN`.

### DIDmultiplegt (dispatcher)

```r
library(polars)
library(DIDmultiplegt)

data("wagepan_mgt", package = "DIDmultiplegt")   # union membership and wages
result <- did_multiplegt(mode = "dyn", df = wagepan_mgt, outcome = "lwage",
                         group = "nr", time = "year", treatment = "union",
                         effects = 5, placebo = 2, graph_off = TRUE)
summary(result)
result$plot
```

The older API (`did_multiplegt(df, Y, G, T, D, estimator = ...)`, `"stat"` mode,
`data("wagepan")`, `plot(result)`) no longer exists in 2.0.0.

### Data Preparation for DCDH Estimators

These commands take the observed treatment path. Build a binary indicator from
adoption timing only when treatment really is binary and absorbing:

```r
data("mpdta", package = "did")
mpdta$treat <- as.integer(mpdta$first.treat > 0 & mpdta$year >= mpdta$first.treat)
table(mpdta$treat)
```

For non-binary or continuous treatments, pass the treatment intensity itself.

---

## 2. Counterfactual Estimators (fect) and gsynth

`fect` imputes untreated outcomes from a fixed-effects (`"fe"`), interactive
fixed-effects (`"ife"`), or matrix-completion (`"mc"`) model fitted to untreated
observations. Unlike `gsynth`, it accepts treatments that switch off, and it
reports placebo, carryover, and equivalence tests.

```r
library(fect)
data(fect)   # simdata: 99 units switch treatment off at least once

out <- fect(Y ~ D + X1 + X2, data = simdata, index = c("id", "time"),
            method = "fe", force = "two-way", se = TRUE, nboots = 200,
            parallel = FALSE, seed = 123)
out$est.avg                          # overall ATT
head(out$est.att.off)                # effects after treatment switches off

pl <- fect(Y ~ D + X1 + X2, data = simdata, index = c("id", "time"),
           method = "fe", force = "two-way", se = TRUE, nboots = 200,
           parallel = FALSE, seed = 123,
           placeboTest = TRUE, placebo.period = c(-2, 0))
pl$est.placebo                       # significant here: try method = "ife"
```

`fect_sens()` adds HonestDiD-style bounds to a fit with `se = TRUE` and
`placeboTest = TRUE`, but it needs the GitHub-only `HonestDiDFEct` package.

### gsynth

`gsynth()` calls `fect(method = "gsynth")`. It stops with "Gsynth can't be used
when treatments have reversals." Its defaults are not those of `fect()`:

```r
library(gsynth)
str(formals(gsynth)[c("force", "r", "CV", "estimator", "se", "nboots",
                      "inference", "parallel", "min.T0")])
# force = "unit", r = 0, CV = TRUE, estimator = "ife", se = FALSE,
# nboots = 200, inference = NULL (parametric for IFE without EM),
# parallel = TRUE, min.T0 = 5
```

```r
library(gsynth)
data(gsynth)   # simdata here has no treatment reversals

gsc <- gsynth(Y ~ D + X1 + X2, data = simdata, index = c("id", "time"),
              force = "two-way", r = c(0, 5), CV = TRUE, se = TRUE,
              inference = "parametric", nboots = 200, parallel = FALSE,
              seed = 2139)
gsc$est.avg                          # ATT with parametric-bootstrap SE
gsc$r.cv                             # factors chosen by cross-validation
plot(gsc, type = "counterfactual")
```

For matrix completion, use `estimator = "mc"` (bootstrap inference) or
`fect(method = "mc")`.

---

## 3. Synthetic Difference-in-Differences (`synthdid`)

Combines synthetic-control unit weights with DiD time weights. Designed for
block adoption: all treated units start treatment at the same time. GitHub-only:
`remotes::install_github("synth-inference/synthdid")`.

```r
library(synthdid)

data("california_prop99")                  # one treated state
setup <- panel.matrices(california_prop99)
tau_hat <- synthdid_estimate(setup$Y, setup$N0, setup$T0)

set.seed(12345)
se <- sqrt(vcov(tau_hat, method = "placebo"))
sprintf("SDID estimate: %.2f (placebo SE %.2f)", tau_hat, se)
sqrt(vcov(tau_hat, method = "jackknife"))  # NA: needs two or more treated units
plot(tau_hat)
```

With one treated unit, `"bootstrap"` and `"jackknife"` return `NA`; only the
placebo variance works, and it assumes homoskedastic errors across units. With
several treated units, compare placebo and jackknife standard errors.

---

## 4. Extended TWFE (`etwfe`)

Wooldridge's extended TWFE: a saturated cohort-by-period regression estimated
with `fixest`, followed by `emfx()` aggregation. Use it only for absorbing
treatment; it is not a reversible-treatment method.

```r
library(etwfe)

data("mpdta", package = "did")    # never-treated: first.treat = 0 (Inf also works)

mod <- etwfe(fml = lemp ~ lpop, tvar = year, gvar = first.treat, data = mpdta,
             cgroup = "never",    # needed for pre-treatment leads
             vcov = ~countyreal)
emfx(mod, type = "simple")         # overall ATT
event <- emfx(mod, type = "event") # e = -4 ... 3; -1 is the reference
event
plot(event)
```

With the default `cgroup = "notyet"`, `emfx(type = "event")` returns only
post-treatment event times (0-3 here), so there are no leads to check.
Never-treated units coded `NA` make `etwfe()` fail.

---

## 5. Continuous Dose with Staggered Adoption (`contdid`)

For units that start untreated and, at adoption, receive a dose that stays fixed,
with never-treated or not-yet-treated comparison units. Targets: `ATT(d)`
(`target_parameter = "level"`) or `ACRT(d)` (`"slope"`). Use version 0.1.3 or
later; earlier versions had wrong standard errors and ignored several arguments.

```r
library(contdid)

set.seed(1234)
df <- simulate_contdid_data(n = 1000, num_time_periods = 4, num_groups = 4,
                            dose_linear_effect = 0, dose_quadratic_effect = 0)

dose_res <- cont_did(
  yname = "Y", tname = "time_period", idname = "id", dname = "D", gname = "G",
  data = df, target_parameter = "slope", aggregation = "dose",
  control_group = "notyettreated", degree = 3, num_knots = 1,
  biters = 100, cband = TRUE
)
summary(dose_res)
ggcont_did(dose_res, type = "acrt")
```

Version 0.1.3 does not support covariates, unbalanced panels, or discrete doses.
Its formals default to `control_group = "notyettreated"` and `cband = FALSE`,
whatever the argument descriptions say; pass both explicitly.

---

## 6. Triple Differences (`triplediff`)

For a treatment enabled at the group level (for example, by state) that only an
eligible partition can take up. `ddd()` estimates doubly robust group-time DDD
effects, with two periods or staggered enabling dates.

```r
library(triplediff)

set.seed(1234)
dat <- gen_dgp_mult_periods(size = 1000, dgp_type = 1)[["data"]]

out <- ddd(yname = "y", tname = "time", idname = "id", gname = "state",
           pname = "partition", xformla = ~ cov1 + cov2 + cov3 + cov4,
           data = dat, control_group = "nevertreated", base_period = "universal",
           cluster = "cluster")
summary(agg_ddd(out, type = "eventstudy", cluster = "cluster"))
summary(agg_ddd(out, type = "simple", cluster = "cluster"))
```

Code never-enabled groups as 0 or `Inf` (`NA` drops them). Pass `cluster` to
`ddd()` itself: `agg_ddd()` cannot add clustering afterwards and falls back to
i.i.d. standard errors with a warning.

---

## 7. Yatchew Linearity Test (`YatchewTest`)

Tests whether the conditional mean of an outcome is linear (or a polynomial of
order `order`) in a treatment dose. Use it as a functional-form diagnostic, not
an identification test. `DIDHAD::did_had(yatchew = TRUE)` runs it for each effect.

```r
library(YatchewTest)

set.seed(123)
n <- 1000
x <- rnorm(n)
y <- 2 + 0.5 * x + 0.3 * x^2 + rnorm(n)      # true relationship is quadratic
test_data <- data.frame(x = x, y = y)

result <- yatchew_test(data = test_data, Y = "y", D = "x", het_robust = TRUE)
print(result)
p_value <- result$results[, "p-value"]       # result$p_value does not exist

if (p_value < 0.05) {
  cat("Reject linearity: consider a nonlinear specification.\n")
  quad <- yatchew_test(data = test_data, Y = "y", D = "x",
                       het_robust = TRUE, order = 2)
  print(quad$results[, "p-value"])           # quadratic is not rejected
} else {
  cat("Linearity is not rejected.\n")
}
```

---

## Other Packages

Not part of the documented package set; consider them when a design needs them.

**P2 candidates** (add a doc set only after a real workflow needs one):

- `eventstudyr` (CRAN): linear panel event studies with sup-t bands and the
  least-wiggly path through the Wald region (Freyaldenhoven et al.).
- `qte` 2.x (CRAN): quantile and distributional treatment effects, including
  DiD-based identification with staggered adoption.
- `PanelMatch` (CRAN): matching on treatment histories in time-series
  cross-sectional data, allowing treatment to switch on and off.

**Mention only:**

- `ptetools` (CRAN): building blocks for group-time estimators; `contdid` runs on it.
- `fastdid` (CRAN): fast Callaway-Sant'Anna estimators for large panels, with
  time-varying covariates and multiple events.
- `EquiTrends` (CRAN): equivalence tests for pre-trends.
- `twfeweights` (GitHub-only): TWFE weight decompositions.
- `cdid` (CRAN): chained DiD for panels with missing outcomes, with `did`'s
  `att_gt()`/`aggte()` interface.
- `augsynth` (GitHub-only): augmented synthetic control, including staggered adoption.
- `didhetero` (GitHub-only): group-time ATTs as functions of a continuous covariate.
- `badcontrols` (CRAN): DiD with time-varying covariates affected by treatment.
- `coresynth` and `scpi` (CRAN): synthetic-control toolkits; `scpi` adds
  prediction intervals.
- LP-DiD (local-projections DiD): a `fixest::feols()` recipe on long
  differences; no package is needed.

**Skip:** R `DoubleML` (no DiD estimators), `DIDmultiplegtSTAT` (R port stale,
not on CRAN), and the `csdid`/`jwdid` ports (use `did` and `etwfe`).

---

## Choosing the Right Advanced Method

| Scenario | Recommended Method |
|----------|--------------------|
| Binary treatment switches on and off | `DIDmultiplegtDYN`, or `fect` for imputation with placebo and carryover tests (not `gsynth` or `etwfe`) |
| Non-binary treatment that changes over time | `DIDmultiplegtDYN` (`continuous =` if every group starts at a different dose) |
| Fixed continuous dose adopted at staggered dates, with untreated units | `contdid` |
| One adoption date and no untreated units | `DIDHAD` (with `yatchew = TRUE`) |
| Group-level policy that only an eligible subgroup can take up | `triplediff` |
| Multiple treated units, factor structure, absorbing treatment | `fect` (`method = "ife"`) or `gsynth` |
| All treated units start treatment at the same time | `synthdid` |
| TWFE-like syntax with heterogeneity-robust estimates | `etwfe` (absorbing treatment; `cgroup = "never"` for leads) |
| Is the dose-response linear? | `YatchewTest` |
| Staggered binary absorbing treatment | Core estimators (see `did-step-3-estimation.md`) |
