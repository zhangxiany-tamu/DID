# DiD Troubleshooting Guide

## Contents
- [1. did (Callaway-Sant'Anna)](#1-did-callaway-santanna)
- [2. fixest (Sun-Abraham)](#2-fixest-sun-abraham)
- [3. didimputation (BJS)](#3-didimputation-bjs)
- [4. did2s (Gardner)](#4-did2s-gardner)
- [5. HonestDiD](#5-honestdid)
- [6. staggered](#6-staggered)
- [7. bacondecomp](#7-bacondecomp)
- [8. Cross-Package Version Incompatibilities](#8-cross-package-version-incompatibilities)
- [9. General Defensive Wrapper](#9-general-defensive-wrapper)
- [10. Installation Failures](#10-installation-failures)

Common runtime errors and their fixes, organized by package. Messages are quoted from did 2.3.0, fixest 0.13.2, didimputation, did2s 1.2.0, staggered and HonestDiD 0.2.6. Check here when an estimator throws an error or produces unexpected results.

---

## 1. did (Callaway-Sant'Anna)

### "Dropped N units that were already treated in the first period"

**Cause**: Units first treated at or before the first sample period (always-treated units) have no untreated outcome, so `att_gt()` drops them.

**Fix**: Drop them before every estimator, not only CS, so that all estimators use the same sample. Use `drop_always_treated()` from "Before Any Estimator: Drop Always-Treated Units" in `did-step-3-estimation.md`. The MCP does this for every estimator, reports the count as `metadata.n_always_treated_dropped`, and warns "Dropped N always-treated unit(s) ...". Do not recode them as never-treated (Step 1, Check 5).

### "singular matrix due to not enough control units"

```
Error: An unexpected error occurred, normally associated with a singular matrix
due to not enough control units.
```

**Cause**: A treatment cohort has too few comparison units in some period (often with `control_group = "nevertreated"` and few never-treated units), or covariates are collinear within a cohort.

**Fixes**:
```r
# Fix 1: Use not-yet-treated units as additional controls
cs_out <- att_gt(..., control_group = "notyettreated")

# Fix 2: Use a simpler estimation method (regression instead of doubly robust)
cs_out <- att_gt(..., est_method = "reg")

# Fix 3: Remove covariates that may cause collinearity
cs_out <- att_gt(..., xformla = NULL)
```

### "never treated group is too small"

```
Error: never treated group is too small, try setting control_group="notyettreated"
```

**Fix**: As the message says, `control_group = "notyettreated"`.

### "data[, tname] must be numeric" / "data[, gname] must be numeric"

**Cause**: The time, group or id variable is character or factor. `idname` must be numeric too.

**Fix**:
```r
df$year <- as.numeric(df$year)
df$first_treat <- as.numeric(as.character(df$first_treat))  # as.character first if factor
df$unit_id <- as.integer(factor(df$unit_id))                 # keep a mapping to the labels
```

### "No valid groups"

```
Error: No valid groups. The variable in 'gname' should be expressed as the time
a unit is first treated (0 if never-treated).
```

**Cause**: No treatment date in `gname` falls inside the sample periods, for example dates on a different scale from `tname` (period indices against calendar years) or every cohort first treated after the last period.

**Fix**: Put `gname` on the same scale as `tname`:
```r
range(df$year)
table(df$first_treat)   # first treatment period; 0 for never-treated
```

Never-treated units: `0` (`Inf` gives the same result). **`NA` is not an error but changes the estimand**: `att_gt()` drops those rows ("dropped 1545 rows from original data due to missing data" on `mpdta`), finds no never-treated group, and turns the last-treated cohort into the comparison group ("The last treated cohort is being coerced as 'never-treated' units"). The `mpdta` ATT moves from -0.0400 to -0.0440. Recode with `recode_never_treated()` from Step 1.

### "All observations dropped while converting data to balanced panel"

```
Error: All observations dropped while converting data to balanced panel.
Consider setting `panel = FALSE` and/or revisiting 'idname'.
```

**Causes**: every unit misses at least one period; `idname` does not identify units; or `gname` is a 0/1 ever-treated flag instead of the first treatment period (this also produces the error).

**Fixes**:
```r
any(duplicated(df[, c("unit_id", "year")]))   # must be FALSE
table(df$first_treat)                          # treatment dates, not 0/1

# Keep incomplete units: att_gt() then uses the repeated cross-section
# estimators, which can be much noisier (see Step 3)
cs_out <- att_gt(..., allow_unbalanced_panel = TRUE)
```

Filling gaps with `tidyr::complete()` does not help: the added rows have missing outcomes and are dropped again. `panel = FALSE` is meant for repeated cross-sections. Imputation estimators (BJS, Gardner) use every available observation of incomplete units.

### Missing values in att_gt results

`att_gt()` returns `NA` for group-time cells where estimation failed. These propagate to `aggte()`.

```r
cs_agg <- aggte(cs_out, type = "dynamic", na.rm = TRUE)
```

Dropping cells changes the aggregation; report which cells were missing.

### Singular covariance in downstream analysis

```
Warning: Not returning pre-test Wald statistic due to singular covariance matrix
```

**Cause**: Some group-time cells have zero or `NA` variance, usually from singleton cohorts. The same rows make the event-study covariance singular for pretrends and HonestDiD; with a universal base, the reference period (`e = -1`, or `-1 - anticipation`) always has zero variance.

**Fix**: Build the covariance from the influence function and drop the zero-variance event times:
```r
cs_es <- aggte(cs_out, type = "dynamic", bstrap = FALSE, cband = FALSE)
V <- cs_event_vcov(cs_es)   # Step 4, "Power Analysis with Callaway-Sant'Anna (CS) Estimates"
ok <- is.finite(diag(V)) & diag(V) > 0
cat("Dropped event times:", cs_es$egt[!ok], "\n")
betahat <- cs_es$att.egt[ok]
tVec    <- cs_es$egt[ok]
sigma   <- V[ok, ok, drop = FALSE]
```

If many event times drop out, drop the tiny cohorts before estimation and report it. Do not merge them into neighbouring cohorts (that assigns the wrong adoption dates), and do not replace the covariance with `diag(se^2)`.

---

## 2. fixest (Sun-Abraham)

### Fewer coefficients than expected

`sunab()` estimates one coefficient per cohort and relative period, then aggregates them. Coefficients that are collinear are removed (fixest notes the removal); `coef()` shows only the aggregated event-time effects.

**Diagnosis**:
```r
sa_out$collin.var                                 # removed coefficients (NULL if none)
coeftable(summary(sa_out, agg = FALSE))           # cohort-by-period coefficients
table(df$cohort[!duplicated(df$unit_id)])         # units per cohort
```

**Common causes**: no never-treated units while the last-treated cohort's treated periods are still in the data (use that cohort as the control and drop the periods from its adoption on: "No Never-Treated Units" in `did-step-3-estimation.md`), cohorts with very few units, and event times that one cohort reaches alone.

**Fix**: Drop tiny cohorts and report it, bin distant event times with `bin.rel`, or use CS. See "Warning: Small or Singleton Cohorts" in `did-step-3-estimation.md`. Do not merge cohorts.

### could not find function "sunab"

```
Error in sunab(cohort, period) : could not find function "sunab"
```

**Cause**: In fixest 0.13.2, `sunab()` is not an exported function. It works only inside a fixest estimation formula (`feols()`, `feglm()`, ...); calling it in `lm()`, `model.matrix()` or on its own gives this error. Very old fixest versions do not have it at all.

**Fix**: Use it in a fixest formula, and update fixest if needed:
```r
sa_out <- feols(y ~ sunab(cohort, period) | id + period, data = df, cluster = ~id)
```

### "NOTE: x observations removed because of NA values"

**Most common cause with `sunab()`**: never-treated units coded `NA` in the cohort variable. `sunab()` drops every such row: on `mpdta`, 1,545 rows and an ATT of -0.0287 instead of -0.0400.

**Fix**: Code never-treated units as `Inf`:
```r
df$cohort[is.na(df$cohort)] <- Inf   # only units known to be never-treated
sa_out <- feols(y ~ sunab(cohort, period) | id + period, data = df, cluster = ~id)
```

**Other causes**: `NA` values in the outcome or other regressors:
```r
sum(is.na(df$outcome))
sum(is.na(df$cohort))   # 0 after the Inf recode
```

### feols() convergence warnings

**Diagnosis and fix**:
```r
summary(check_conv_feols(sa_out))   # first-order conditions; should be close to 0

# Raise the iteration limit and tighten the tolerance (defaults 10000 and 1e-6)
sa_out <- feols(..., fixef.iter = 100000, fixef.tol = 1e-8)
```

### VCOV not positive semi-definite

```
Warning: The VCOV matrix is not positive semi-definite and was 'fixed' (see ?vcov).
```

**Cause**: Tiny cohorts or long leads and lags that one cohort reaches alone; multi-way clustering can also produce it (two-way clustering by county and year on `mpdta` does). fixest replaces the negative eigenvalues with zero, so downstream HonestDiD and pretrends results rest on a modified matrix.

**Fixes** (details and a `bin.rel` example in "Warning: Non-Positive-Semi-Definite VCOV" in `did-step-3-estimation.md`):
1. Drop tiny cohorts and report it.
2. Bin distant event times in the estimation with `sunab(..., bin.rel = ...)`. `iplot(xlim = )` only changes the figure.
3. Use CS, which estimates each group-time effect separately.

**Keep cluster-robust standard errors.** Switching to heteroskedasticity-robust standard errors removes the warning by ignoring within-unit correlation. In a placebo simulation (300 units, 10 periods, AR(1) errors with ρ = 0.8, no true effect) they rejected in 9.8% of 500 replications at the 5% level, against 4.8% for clustered errors.

---

## 3. didimputation (BJS)

### Data type and balance

`did_imputation()` accepts a data.frame or a data.table, returns a data.table, and does not need a balanced panel: it imputes untreated outcomes from every untreated observation. No conversion or balancing step is needed.

### Never-treated coding

Use zero for never-treated units; `NA` and `Inf` give the same result. A finite future value creates artificial event times and can mark never-treated units as treated if the sample extends past that value. Normalize only units known to be never-treated; do not guess from an arbitrary future cohort.

```r
g <- df$first_treat
g[is.na(g) | is.infinite(g)] <- 0   # only units known to be never-treated
df$first_treat <- g
```

### "Pretrends not found in event_time"

**Cause**: `pretrends` lists leads that do not exist in the data.

**Fix**: Check the available event times, then request only those (or `pretrends = TRUE` for all):
```r
g <- df$first_treat
treated_rows <- !is.na(g) & is.finite(g) & g > 0
table(df$year[treated_rows] - g[treated_rows])   # available event times

bjs_es <- did_imputation(..., horizon = TRUE, pretrends = -3:-1)
```

The leads are estimated relative to the untreated periods that are not listed, so the estimates change with the set requested.

---

## 4. did2s (Gardner)

### Missing or wrong treatment indicator

`did2s()` needs a 0/1 column that is 1 in treated periods, named in `treatment`. It does not derive it from a timing variable, and the errors do not point to the cause:

```
Error: The data set contains 0 observation: the estimation cannot be done.
```
(`treatment` names a column that does not exist), or

```
Error: After removing NAs, not a single explanatory variable is different from 0.
```
(`treatment = "treat"` on `mpdta`, which is an ever-treated flag).

**Fix**:
```r
df$D <- as.integer(!is.na(df$first_treat) & df$first_treat > 0 &
                   df$year >= df$first_treat)
```

### Units silently dropped

The first stage uses fixest's default `fixef.rm`, which removes fixed effects estimated from a single observation. A unit with one untreated period then disappears: on `mpdta` the 2004 cohort is lost (2,400 of 2,500 rows, ATT -0.0337 instead of -0.0477). Run `did2s()` through `did2s_keep_all()` from "Keep Every Fixed Effect" in `did-step-3-estimation.md`.

### First stage uses the wrong fixed effects

The first stage defines the untreated outcome model. If parallel trends is assumed for units, use unit fixed effects; cluster-level fixed effects (e.g. state for county data) give a different model without any error.

```r
did2s(..., first_stage = ~ 0 | unit + year)   # unit is the panel identifier
```

---

## 5. HonestDiD

### "sigma is not numerically positive semi-definite"

```
Warning: sigma is not numerically positive semi-definite
```

**Cause**: Floating-point asymmetry or tiny negative eigenvalues, for example in a covariance assembled from several sources.

**Fix**: Symmetrize and clip negative eigenvalues:
```r
sigma_sym <- (sigma + t(sigma)) / 2
eig <- eigen(sigma_sym, symmetric = TRUE)
eig$values[eig$values < 0] <- 0
sigma_fixed <- eig$vectors %*% diag(eig$values) %*% t(eig$vectors)
```

If the negative eigenvalues are not negligible (well above 1e-10 in absolute value), fix the source instead: see the fixest PSD entry above. Do not switch to `diag(se^2)`.

### "Solver did not find an optimum"

**Cause**: One of the optimization problems inside the confidence-set computation failed, usually with a poorly conditioned `sigma` (check `kappa(sigma)`).

**Fixes**:
```r
# Fix 1: Use a pre-specified, shorter event window (Step 5, "Run time")

# Fix 2: One post-period effect at a time. Keep every coefficient and the
# number of post periods; change only l_vec.
results_e1 <- createSensitivityResults_relativeMagnitudes(
  betahat = beta_sub, sigma = sigma_sub,
  numPrePeriods = numPrePeriods, numPostPeriods = numPostPeriods,
  l_vec = basisVector(2, numPostPeriods),   # the second post period (e = 1)
  Mbarvec = c(0, 0.5, 1))
```

Setting `numPostPeriods = 1` with the full coefficient vector errors ("betahat (7 by 1) and pre + post periods (3 + 1) were non-conformable").

### "betahat (...) and sigma (...) were non-conformable"

```
Error: betahat (5 by 1) and sigma (7 by 7) were non-conformable
```

**Cause**: `betahat` and `sigma` were subset differently, usually when the reference period was removed from one but not the other.

**Fix**: Subset both with the same index (`validate_periods()` in Step 5):
```r
ref  <- -1                  # omitted reference period (-1 - anticipation for CS)
keep <- which(tVec != ref)  # drop the reference period from both
beta_sub  <- betahat[keep]
sigma_sub <- sigma[keep, keep]
numPrePeriods  <- sum(tVec[keep] < ref)
numPostPeriods <- sum(tVec[keep] > ref)
```

### "betahat (...) and pre + post periods (...) were non-conformable"

**Cause**: `numPrePeriods + numPostPeriods` differs from `length(betahat)`.

```r
cat(sprintf("betahat length: %d; numPrePeriods + numPostPeriods = %d\n",
            length(beta_sub), numPrePeriods + numPostPeriods))
```

The related "l_vec (length ...) and post periods (...) were non-conformable" means `l_vec` needs one weight per post period.

### "CI is open at one of the endpoints; CI length may not be accurate"

```
Warning: CI is open at one of the endpoints; CI length may not be accurate
```

**Cause**: For relative magnitudes, HonestDiD tests a grid of candidate values between `grid.lb` and `grid.ub` (default -20 to +20 standard errors of the target estimate) and reports the accepted ones. The warning means the accepted set reaches the edge of that grid: the reported bound is the grid edge, and the true interval is wider. It is common at large M̄.

**Example** (SA on `mpdta`, target = average of the post periods): at M̄ = 3 the default grid is ±0.40 and the lower bound stops at -0.401 with the warning. With a wider grid the interval is [-0.447, 0.294] and the warning disappears:

```r
results <- createSensitivityResults_relativeMagnitudes(
  betahat = beta_sub, sigma = sigma_sub,
  numPrePeriods = numPrePeriods, numPostPeriods = numPostPeriods,
  l_vec = rep(1 / numPostPeriods, numPostPeriods), Mbarvec = 3,
  grid.lb = -1, grid.ub = 1, gridPoints = 2000)   # wider grid, similar spacing
```

**Interpretation**: an open endpoint means the reported interval is too short. Widen the grid until the warning disappears. If no reasonable grid closes the interval, report that the robust interval is unbounded at that M̄.

---

## 6. staggered

### Never-treated coding

`staggered()` reads `0` as a cohort first treated in period 0, so the estimate is wrong without any error (`mpdta`: -0.370 instead of -0.047). `NA` fails with an unrelated message ("Can't recycle `.l[[1]]` (size 3) to match `.l[[3]]` (size 4)").

```r
df$first_treat[is.na(df$first_treat) | df$first_treat == 0] <- Inf   # never-treated only
```

### Unbalanced panels

`staggered()` drops every unit with a missing period, with a warning. Compare the unit count with the data, or use an imputation estimator.

---

## 7. bacondecomp

### Treatment variable is not binary

`bacon()` needs a 0/1 indicator of treated periods, not a timing variable.

**Wrong**:
```r
bacon(outcome ~ first_treat, ...)  # first_treat is timing (e.g., 2004, 2006)
```

**Correct**:
```r
df$D <- as.integer(!is.na(df$first_treat) & df$first_treat > 0 &
                   df$year >= df$first_treat)
bacon(outcome ~ D, data = df, id_var = "unit_id", time_var = "year")
```

### "'by' must specify a uniquely valid column" / "missing value where TRUE/FALSE needed"

`bacon()` renames the id and time variables internally. A data column that is already named `id` (when it is not `id_var`) or `treat_time` makes it fail with these messages. Pass only the columns it needs:

```r
bacon(outcome ~ D, data = df[, c("unit_id", "year", "outcome", "D")],
      id_var = "unit_id", time_var = "year")
```

### "Unbalanced Panel" / "NA observations"

`bacon()` stops on unbalanced panels and on missing values. See "Fallback When Panel Cannot Be Balanced" in `did-step-2-diagnostics.md`.

### Treatment reversals

`bacondecomp` is for absorbing treatments only. If units switch treatment off, the monotonicity check in Step 1 (`profile_did_design()`) routes the design to DIDmultiplegtDYN or fect (`did-advanced-methods.md`).

---

## 8. Cross-Package Version Incompatibilities

### fixest version required by did2s / didimputation

Both depend on `fixest` (did2s 1.2.0 and the installed didimputation require fixest >= 0.13.2). If `fixest` is older, they can fail with obscure errors.

**Fix**:
```r
packageDescription("did2s")$Depends   # check the required fixest version
packageVersion("fixest")
install.packages("fixest")            # update fixest first
```

### HonestDiD solver dependencies

HonestDiD imports `CVXR`, `lpSolveAPI` and `Rglpk` (not `ROI` or `ROI.plugin.osqp`). CRAN binaries include the solvers. Building `Rglpk` from source needs the GLPK library (`brew install glpk` on macOS, `libglpk-dev` on Debian/Ubuntu); `CVXR` compiles `osqp`, `ECOSolveR` and `scs`.

```r
install.packages(c("CVXR", "lpSolveAPI", "Rglpk"))
install.packages("HonestDiD")
```

---

## 9. General Defensive Wrapper

Run an estimator once, capture its error and collect its warnings:

```r
safe_did_estimate <- function(expr, method_name) {
  warnings <- character(0)
  result <- withCallingHandlers(
    tryCatch(expr, error = function(e) {
      message(sprintf("[%s] ERROR: %s", method_name, conditionMessage(e)))
      NULL
    }),
    warning = function(w) {
      warnings <<- c(warnings, conditionMessage(w))
      invokeRestart("muffleWarning")
    })
  if (length(warnings) > 0) {
    message(sprintf("[%s] %d warning(s): %s", method_name, length(warnings),
                    paste(unique(warnings), collapse = " | ")))
  }
  list(result = result, warnings = warnings)
}

# Usage
library(did)
data(mpdta)
cs <- safe_did_estimate(
  att_gt(yname = "lemp", tname = "year", idname = "countyreal",
         gname = "first.treat", data = mpdta),
  "Callaway-Sant'Anna")
cs$result     # the MP object, or NULL after an error
cs$warnings   # read them: some warnings change the estimand
```

`tryCatch(expr, warning = ...)` would stop the estimator at its first warning, and re-running `expr` in the handler fits the model twice; the calling handler above records each warning and lets the estimator finish.

---

## 10. Installation Failures

These cover package installation and loading problems, especially on macOS with Homebrew R (Apple Silicon). For runtime errors, see Sections 1–9 above.

### 10.1 macOS Homebrew R: C++ compilation failures

**Symptom**: Installing packages with C++ code (e.g., `sass`, `rgl`, `RcppArmadillo` dependents) fails with:

```
fatal error: 'vector' file not found
```

or similar missing standard library header errors.

**Cause**: `~/.R/Makevars` sets `CXX=g++-15` (or another GCC version). GCC on macOS cannot find the `libc++` headers that R was built against.

**Fix**: Set C++ compilers to `clang++` in `~/.R/Makevars`. A working template for Apple Silicon Homebrew R:

```makefile
# ~/.R/Makevars for Homebrew R on Apple Silicon
# Use clang++ for C++ (required for libc++ compatibility)
CXX    = clang++
CXX11  = clang++
CXX14  = clang++
CXX17  = clang++
CXX20  = clang++

# Use gfortran for Fortran (from gcc formula)
FC     = /opt/homebrew/bin/gfortran
F77    = /opt/homebrew/bin/gfortran
FLIBS  = -L/opt/homebrew/lib/gcc/current -lgfortran -lquadmath -lm
```

After editing, restart R and retry the install.

### 10.2 macOS Homebrew R: `libc++.1.dylib` not found at runtime

**Symptom**: A package installs successfully but fails when loaded:

```
Error: package or namespace load failed for 'rgl':
 .onLoad failed, ...
 dlopen(...rgl.so...): Library not loaded: @rpath/libc++.1.dylib
```

**Cause**: The compiled `.so` file references `@rpath/libc++.1.dylib`, but R's lib directory doesn't contain it. This affects `rgl` and any package linked against `libc++`.

**Fix**: Symlink LLVM's `libc++` into R's lib directory:

```bash
# Find your R lib directory
R_LIB=$(Rscript -e "cat(R.home('lib'))")
# Find your LLVM libc++ (adjust version as needed)
LLVM_LIBCXX=$(find /opt/homebrew/Cellar/llvm -name "libc++.1.dylib" | head -1)
# Create the symlink
ln -sf "$LLVM_LIBCXX" "$R_LIB/libc++.1.dylib"
```

Verify: `library(rgl)` should load without errors.

### 10.3 DIDmultiplegtDYN: polars/Rust dependency

**Symptom**: Installing `DIDmultiplegtDYN` (v2.3.0+) fails with:

```
ERROR: dependency 'polars' is not available
```

or `polars` install fails with:

```
error: could not find `Cargo.toml`
```

**Cause**: DIDmultiplegtDYN v2.3.0 depends on `polars`, a Rust-based data frame library. `polars` requires the Rust toolchain to compile and is not on CRAN.

**Fix** (in order):

```bash
# Step 1: Install Rust (if not already installed)
brew install rust
# Verify: rustc --version && cargo --version
```

```r
# Step 2: Install polars from r-universe
install.packages("polars", repos = "https://community.r-multiverse.org")

# Step 3: Install DIDmultiplegtDYN
install.packages("DIDmultiplegtDYN")
```

### 10.4 DIDmultiplegtDYN: `pl` not found namespace bug

**Symptom**: `DIDmultiplegtDYN` loads but calling `did_multiplegt_dyn()` errors with:

```
Error in ... : object 'pl' not found
```

**Cause**: DIDmultiplegtDYN v2.3.0 references the `pl` object (polars global constructor) in lazy-evaluation contexts without properly importing it into its namespace. The `pl` object only exists in the search path after `library(polars)` is called.

**Fix**: Always load `polars` before loading `DIDmultiplegtDYN` or `DIDmultiplegt`:

```r
library(polars)           # makes `pl` available in the search path
library(DIDmultiplegtDYN) # now finds `pl` during lazy evaluation

# Same applies to the wrapper package
library(polars)
library(DIDmultiplegt)
```

This is a known upstream bug. Check future releases of DIDmultiplegtDYN to see if it has been fixed.

### 10.5 General: identifying missing system dependencies

When `install.packages()` fails, the error is often buried in verbose output. To diagnose:

```r
# Re-run the install and capture the full log
install.packages("pkgname", type = "source", INSTALL_opts = "--no-multiarch")
# Then scroll up to find the FIRST error (not the last "installation failed" line)
```

**Common macOS system dependencies** (install via Homebrew):

| Dependency | Needed by | Install |
|------------|-----------|---------|
| Rust/cargo | polars | `brew install rust` |
| LLVM/clang | C++ packages | `brew install llvm` |
| gfortran | Fortran packages | `brew install gcc` |
| cmake | some compiled packages | `brew install cmake` |

**Tip**: If the error mentions a missing `-l<library>` flag (e.g., `-lgsl`), search Homebrew: `brew search gsl` then `brew install gsl`.

### 10.6 macOS Homebrew R: Xcode Command Line Tools / SDK not found

**Symptom**: Package compilation fails with errors such as:

```
xcrun: error: invalid active developer path
clang++: error: SDK "macosx" cannot be located
fatal error: 'cmath' file not found
```

**Cause**: The Xcode Command Line Tools are missing, broken, or out of sync after a macOS update. Homebrew R can find `clang++`, but the compiler cannot find the macOS SDK headers.

**Fix**:

```bash
# Install or repair the command line tools
xcode-select --install

# If tools are already installed but broken, point xcode-select at them
sudo xcode-select --switch /Library/Developer/CommandLineTools
```

Then verify:

```bash
xcrun --show-sdk-path
clang++ --version
```

If `xcrun --show-sdk-path` fails, fix this before retrying any R package install.

### 10.7 Homebrew tools installed in shell but not visible inside R

**Symptom**: `cargo`, `pkg-config`, `clang++`, or `gfortran` work in Terminal, but R still says they are missing during `install.packages()`.

**Cause**: R may be launched from an environment with a shorter `PATH` than your interactive shell. This is common when RStudio or another GUI app does not inherit your shell startup files.

**Diagnosis**:

```r
Sys.which(c("cargo", "pkg-config", "clang++", "gfortran"))
Sys.getenv("PATH")
```

If these return empty strings even though the tools work in Terminal, R cannot see your Homebrew binaries.

**Fix**: Add Homebrew tool locations to `~/.Renviron` so R sees them consistently:

```sh
PATH=/opt/homebrew/bin:/opt/homebrew/opt/llvm/bin:${PATH}
```

Then restart R and verify with `Sys.which(...)` again before retrying `polars`, `DIDmultiplegtDYN`, or other compiled packages.

### 10.8 DCDH packages fail to load because `rgl` wants OpenGL

**Symptom**: `library(DIDmultiplegt)` or `library(DIDmultiplegtDYN)` fails during load with messages such as:

```r
package or namespace load failed for 'DIDmultiplegtDYN':
 .onLoad failed in loadNamespace() for 'rgl', details:
  call: rgl.init(initValue, onlyNULL)
  error: OpenGL is not available in this build
```

or:

```r
Library not loaded: /opt/X11/lib/libGLU.1.dylib
```

**Cause**: The package imports `rgl`, and in headless or partially configured macOS environments `rgl` tries to initialize an OpenGL device during load. If no display/OpenGL stack is available, the package can fail before you ever reach the DiD function itself.

**Fast workaround**: Force `rgl` to use a NULL device before loading the package:

```r
options(rgl.useNULL = TRUE)
library(DIDmultiplegt)
# or
library(DIDmultiplegtDYN)
```

This was sufficient in the 2026-04-09 local validation pass.

**If you actually need interactive 3D support**: install the missing X11/OpenGL stack, typically via XQuartz on macOS. But for DiD estimation workflows, the NULL-device workaround is usually enough.
