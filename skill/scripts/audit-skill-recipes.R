#!/usr/bin/env Rscript
# ============================================================================
# did-analysis skill — 5-step fallback recipe audit (R side)
# ============================================================================
# Runs the R recipes from skill/references/did-step-{1..5}-*.md on prepared
# DID Examples CSVs and writes per-step results as JSON. The Node driver
# (audit-skill-recipes.mjs) runs one dataset per process and scores the
# output with the same scorers and benchmark table as the MCP audits.
#
# Usage: Rscript --vanilla audit-skill-recipes.R <config.json> <output.json>
#
# <config.json>: { "datasets": [ { name, title, csv, id_var, time_var,
#   gname_var, treat_post_var, outcome_var, control_group, weights_var,
#   has_never_treated, settings: { weighted_estimators, cs_base_period,
#   event_window, power_targets, honest_target, mbar_grid, honest_max_pre,
#   honest_max_post } } ] }
# The output is rewritten after every dataset, so a crash keeps earlier ones.
#
# ## Contents
# - [Setup](#setup)
# - [Helpers](#helpers)
# - [Step 1: treatment structure](#step-1-treatment-structure)
# - [Step 2: TWFE diagnostics](#step-2-twfe-diagnostics)
# - [Step 3: estimation](#step-3-estimation)
# - [Steps 4-5: power and sensitivity](#steps-4-5-power-and-sensitivity)
# - [Main](#main)

# ## Setup
REQUIRED_PACKAGES <- c("jsonlite", "data.table", "panelView", "bacondecomp", "TwoWayFEWeights",
                       "did", "fixest", "didimputation", "did2s", "staggered", "pretrends",
                       "HonestDiD")
REQUIRED_FIELDS <- c("name", "csv", "id_var", "time_var", "gname_var", "treat_post_var",
                     "outcome_var", "control_group")
REQUIRED_SETTINGS <- c("weighted_estimators", "cs_base_period", "event_window", "power_targets",
                       "honest_target", "mbar_grid", "honest_max_pre", "honest_max_post",
                       "honest_bisection_steps")
BACON_FORBIDDEN_TYPES <- c("Later vs Earlier Treated", "Later vs Always Treated")
REFERENCE_PERIOD <- -1L
CI_LEVEL <- 0.95
PLOT_SIZE_IN <- c(width = 9, height = 7)
PLOT_DPI <- 150

`%||%` <- function(a, b) if (is.null(a)) b else a

missing_pkgs <- REQUIRED_PACKAGES[!vapply(REQUIRED_PACKAGES, requireNamespace, logical(1),
                                          quietly = TRUE)]
if (length(missing_pkgs) > 0) {
  stop(sprintf("missing R package(s): %s. Install them (see mcp/r/install_packages.R) and rerun.",
               paste(missing_pkgs, collapse = ", ")), call. = FALSE)
}

# ## Helpers

# Evaluates `expr`, collecting warnings; never throws.
run_block <- function(label, expr) {
  warnings_acc <- character(0)
  withCallingHandlers(
    tryCatch(list(ok = TRUE, value = force(expr), warnings = warnings_acc, error = NULL),
             error = function(e) list(ok = FALSE, value = NULL, warnings = warnings_acc,
                                      error = conditionMessage(e))),
    warning = function(w) {
      warnings_acc <<- c(warnings_acc, conditionMessage(w))
      invokeRestart("muffleWarning")
    })
}

# Cohort column -> numeric; never-treated coded as 0, Inf or NA.
coerce_g <- function(g_col, code = c("zero", "inf", "na")) {
  code <- match.arg(code)
  g <- suppressWarnings(as.numeric(g_col))
  never <- is.na(g) | g == 0 | is.infinite(g)
  g[never] <- switch(code, zero = 0, inf = Inf, na = NA_real_)
  g
}

# Event time = trailing integer of a sunab coefficient name ("year::-2",
# "factor(x)-2"); NA when there is none.
parse_sunab_event_time <- function(nms) {
  suppressWarnings(as.integer(sub("^.*?(-?\\d+)$", "\\1", nms, perl = TRUE)))
}

weights_for <- function(ds, estimator) {
  w <- ds$weights_var
  if (is.null(w) || !nzchar(w) || !(estimator %in% ds$settings$weighted_estimators)) NULL else w
}

overall_row <- function(att, se) {
  z <- stats::qnorm(1 - (1 - CI_LEVEL) / 2)
  att <- as.numeric(att)[1]
  se <- as.numeric(se)[1]
  list(att = att, se = se, ci_lower = att - z * se, ci_upper = att + z * se)
}

# Keeps fixest from dropping fixed effects without untreated observations,
# as the MCP's did2s path does.
with_all_fixef_kept <- function(expr) {
  previous <- fixest::getFixest_estimation()$fixef.rm
  fixest::setFixest_estimation(fixef.rm = "none")
  on.exit(fixest::setFixest_estimation(fixef.rm = previous %||% "perfect"), add = TRUE)
  force(expr)
}

validate_dataset <- function(ds) {
  absent <- setdiff(REQUIRED_FIELDS, names(ds))
  absent_settings <- setdiff(REQUIRED_SETTINGS, names(ds$settings))
  if (length(absent) + length(absent_settings) > 0) {
    stop(sprintf("dataset config lacks field(s): %s", paste(c(absent, paste0("settings$", absent_settings)),
                                                          collapse = ", ")), call. = FALSE)
  }
  ds$settings <- lapply(ds$settings, function(x) if (is.list(x)) unlist(x) else x)
  ds
}

read_panel <- function(ds) {
  if (!file.exists(ds$csv)) stop(sprintf("prepared CSV missing: %s", ds$csv), call. = FALSE)
  df <- data.table::fread(ds$csv, data.table = FALSE, na.strings = c("", "NA"))
  numeric_cols <- intersect(c(ds$time_var, ds$outcome_var, ds$treat_post_var, ds$weights_var), names(df))
  df[numeric_cols] <- lapply(df[numeric_cols], function(x) suppressWarnings(as.numeric(x)))
  df
}

# ## Step 1: treatment structure

step1_recipe <- function(df, ds) {
  g <- coerce_g(df[[ds$gname_var]], "na")
  unit_g <- tapply(g, df[[ds$id_var]], function(x) x[1])
  n_cohorts <- length(unique(g[is.finite(g)]))
  cohorts <- run_block("cohorts", list(
    timing = if (n_cohorts > 1) "STAGGERED" else if (n_cohorts == 1) "CANONICAL" else "NO_TREATMENT",
    n_cohorts = n_cohorts,
    n_never_units = sum(is.na(unit_g)),
    cohort_units = as.list(table(unit_g[!is.na(unit_g)]))))
  balance <- run_block("balance", {
    n_units <- length(unique(df[[ds$id_var]]))
    n_times <- length(unique(df[[ds$time_var]]))
    list(n_units = n_units, n_times = n_times, n_rows = nrow(df), balanced = nrow(df) == n_units * n_times)
  })
  panelview <- run_block("panelView", {
    path <- render_panelview(df, ds)
    size <- if (file.exists(path)) as.numeric(file.info(path)$size) else 0
    list(plot_ok = size > 0, plot_path = path, plot_size = size)
  })
  list(cohorts = cohorts, balance = balance, panelview = panelview)
}

# Treatment rollout plot; the device is closed even when panelview() fails.
render_panelview <- function(df, ds) {
  path <- tempfile(fileext = ".png")
  grDevices::png(path, width = PLOT_SIZE_IN[["width"]], height = PLOT_SIZE_IN[["height"]],
                 units = "in", res = PLOT_DPI)
  on.exit(grDevices::dev.off(), add = TRUE)
  plot <- panelView::panelview(
    formula = stats::as.formula(sprintf("%s ~ %s", ds$outcome_var, ds$treat_post_var)),
    data = df, index = c(ds$id_var, ds$time_var), pre.post = TRUE)
  if (inherits(plot, "gg")) print(plot)
  path
}

# ## Step 2: TWFE diagnostics

step2_recipe <- function(df, ds) {
  bacon <- run_block("bacon", {
    res <- bacondecomp::bacon(stats::as.formula(sprintf("%s ~ %s", ds$outcome_var, ds$treat_post_var)),
                              data = df, id_var = ds$id_var, time_var = ds$time_var, quietly = TRUE)
    types <- as.character(res$type)
    list(forbidden_pct = 100 * sum(res$weight[types %in% BACON_FORBIDDEN_TYPES], na.rm = TRUE),
         weights_by_type = as.list(tapply(res$weight, types, sum)),
         n_comparisons = nrow(res))
  })
  weights <- run_block("twowayfeweights", {
    d <- df
    d$.twfe_G <- as.integer(as.factor(d[[ds$id_var]]))
    res <- TwoWayFEWeights::twowayfeweights(data = d, Y = ds$outcome_var, G = ".twfe_G",
                                            T = ds$time_var, D = ds$treat_post_var, type = "feTR")
    list(sum_plus = as.numeric(res$sum_plus), sum_minus = as.numeric(res$sum_minus),
         nr_plus = as.numeric(res$nr_plus), nr_minus = as.numeric(res$nr_minus),
         beta = as.numeric(res$beta), sensibility = as.numeric(res$sensibility %||% NA_real_))
  })
  list(bacon = bacon, weights = weights)
}

# ## Step 3: estimation

fit_cs <- function(df, ds) {
  d <- df
  d$.g_cs <- coerce_g(d[[ds$gname_var]], "zero")
  args <- list(yname = ds$outcome_var, tname = ds$time_var, idname = ds$id_var, gname = ".g_cs",
               data = d, control_group = ds$control_group, base_period = ds$settings$cs_base_period,
               bstrap = FALSE, cband = FALSE)
  args$weightsname <- weights_for(ds, "cs")
  agg <- did::aggte(do.call(did::att_gt, args), type = "simple", na.rm = TRUE)
  overall_row(agg$overall.att, agg$overall.se)
}

# Fitted once; steps 3, 4 and 5 all use this model.
fit_sa <- function(df, ds) {
  d <- df
  d$.g_sa <- coerce_g(d[[ds$gname_var]], "inf")
  w <- weights_for(ds, "sa")
  fixest::feols(stats::as.formula(sprintf("%s ~ sunab(.g_sa, %s) | %s + %s", ds$outcome_var,
                                          ds$time_var, ds$id_var, ds$time_var)),
                data = d, weights = if (is.null(w)) NULL else stats::as.formula(paste0("~", w)),
                cluster = stats::as.formula(paste0("~", ds$id_var)), notes = FALSE)
}

sa_overall <- function(fit) {
  ct <- fixest::coeftable(summary(fit, agg = "att"))
  overall_row(ct["ATT", 1], ct["ATT", 2])
}

fit_bjs <- function(df, ds) {
  d <- df
  d$.g_bjs <- coerce_g(d[[ds$gname_var]], "zero")
  args <- list(data = d, yname = ds$outcome_var, gname = ".g_bjs", tname = ds$time_var,
               idname = ds$id_var)
  args$wname <- weights_for(ds, "bjs")
  res <- as.data.frame(do.call(didimputation::did_imputation, args))
  overall_row(res$estimate[1], res$std.error[1])
}

fit_did2s <- function(df, ds) {
  d <- df
  g <- coerce_g(d[[ds$gname_var]], "zero")
  d$.treat_d2 <- as.integer(g > 0 & d[[ds$time_var]] >= g)
  args <- list(data = d, yname = ds$outcome_var,
               first_stage = stats::as.formula(sprintf("~ 0 | %s + %s", ds$id_var, ds$time_var)),
               second_stage = ~ i(.treat_d2, ref = 0), treatment = ".treat_d2",
               cluster_var = ds$id_var)
  args$weights <- weights_for(ds, "did2s")
  res <- with_all_fixef_kept(do.call(did2s::did2s, args))
  overall_row(stats::coef(res)[1], sqrt(diag(as.matrix(stats::vcov(res))))[1])
}

fit_staggered <- function(df, ds) {
  d <- df
  d$.g_stg <- coerce_g(d[[ds$gname_var]], "inf")
  res <- staggered::staggered(df = d, i = ds$id_var, t = ds$time_var, g = ".g_stg",
                              y = ds$outcome_var, estimand = "simple")
  overall_row(res$estimate[1], res$se[1])
}

step3_recipe <- function(df, ds, sa_fit) {
  sa <- if (sa_fit$ok) run_block("sa", sa_overall(sa_fit$value)) else sa_fit[c("ok", "value", "warnings", "error")]
  list(cs = run_block("cs", fit_cs(df, ds)), sa = sa, bjs = run_block("bjs", fit_bjs(df, ds)),
       did2s = run_block("did2s", fit_did2s(df, ds)),
       staggered = run_block("staggered", fit_staggered(df, ds)))
}

# ## Steps 4-5: power and sensitivity

# SA event study with full covariance, inside the event window, reference
# period dropped, sorted by event time.
sa_event_study <- function(fit, window) {
  bv <- HonestDiD:::sunab_beta_vcv(fit)
  t_all <- parse_sunab_event_time(rownames(bv$beta))
  if (anyNA(t_all)) stop("could not parse SA event times from sunab_beta_vcv", call. = FALSE)
  keep <- which(t_all >= window[1] & t_all <= window[2] & t_all != REFERENCE_PERIOD)
  keep <- keep[order(t_all[keep])]
  list(beta = as.numeric(bv$beta)[keep], sigma = bv$sigma[keep, keep, drop = FALSE], tVec = t_all[keep])
}

step4_recipe <- function(es, ds) run_block("power", {
  slopes <- lapply(ds$settings$power_targets, function(tp) list(target_power = tp, slope = tryCatch(
    as.numeric(pretrends::slope_for_power(sigma = es$sigma, targetPower = tp, tVec = es$tVec,
                                          referencePeriod = REFERENCE_PERIOD)),
    error = function(e) {
      warning(sprintf("slope_for_power failed at power=%.2f: %s", tp, conditionMessage(e)), call. = FALSE)
      NA_real_
    })))
  list(source = "sa-full-vcv", slopes = slopes, tVec = as.list(es$tVec))
})

# Most recent `max_pre` pre periods and earliest `max_post` post periods.
honest_window <- function(es, max_pre, max_post) {
  pre <- utils::tail(sort(es$tVec[es$tVec < 0]), max_pre)
  post <- utils::head(sort(es$tVec[es$tVec >= 0]), max_post)
  keep <- es$tVec %in% c(pre, post)
  list(beta = es$beta[keep], sigma = es$sigma[keep, keep, drop = FALSE], tVec = es$tVec[keep],
       n_pre = length(pre), n_post = length(post), post = post)
}

ci_excludes_zero <- function(lb, ub) is.finite(lb) & is.finite(ub) & (lb > 0 | ub < 0)

# Largest tested M whose robust CI excludes 0, walking the grid upward;
# 0 when the original CI covers 0; the largest M (censored) if none covers.
# `lo`/`hi` bracket the breakdown for bisection when both are tested values.
find_breakdown <- function(grid, lb, ub, significant_original) {
  if (!isTRUE(significant_original)) return(list(breakdown_M = 0, breakdown_censored = FALSE))
  first_cover <- which(!ci_excludes_zero(lb, ub))[1]
  if (is.na(first_cover)) return(list(breakdown_M = max(grid), breakdown_censored = TRUE))
  if (first_cover == 1) return(list(breakdown_M = 0, breakdown_censored = FALSE))
  list(breakdown_M = grid[first_cover - 1], breakdown_censored = FALSE,
       lo = grid[first_cover - 1], hi = grid[first_cover])
}

# Bisection between an excluding `lo` and a covering `hi`, as the MCP does.
refine_breakdown <- function(run_one, lo, hi, steps) {
  for (k in seq_len(steps)) {
    mid <- (lo + hi) / 2
    ci <- run_one(mid)
    if (ci_excludes_zero(ci$lb[1], ci$ub[1])) lo <- mid else hi <- mid
  }
  lo
}

step5_recipe <- function(es, ds) run_block("honest", {
  s <- ds$settings
  if (!identical(s$honest_target, "post_average")) stop("only honest_target = 'post_average' is supported")
  w <- honest_window(es, s$honest_max_pre, s$honest_max_post)
  if (w$n_pre == 0 || w$n_post == 0) stop(sprintf("need pre and post periods (pre=%d, post=%d)", w$n_pre, w$n_post))
  l_vec <- rep(1 / w$n_post, w$n_post)
  grid <- sort(as.numeric(s$mbar_grid))
  run_rm <- function(mbar) as.data.frame(HonestDiD::createSensitivityResults_relativeMagnitudes(
    betahat = w$beta, sigma = w$sigma, numPrePeriods = w$n_pre, numPostPeriods = w$n_post,
    Mbarvec = mbar, l_vec = l_vec))
  robust <- run_rm(grid)
  robust <- robust[order(robust$Mbar), c("lb", "ub", "Mbar")]
  original <- HonestDiD::constructOriginalCS(betahat = w$beta, sigma = w$sigma, numPrePeriods = w$n_pre,
                                             numPostPeriods = w$n_post, l_vec = l_vec)
  significant <- isTRUE(ci_excludes_zero(original$lb, original$ub))
  bd <- find_breakdown(robust$Mbar, robust$lb, robust$ub, significant)
  if (!is.null(bd$hi)) bd$breakdown_M <- refine_breakdown(run_rm, bd$lo, bd$hi, s$honest_bisection_steps)
  list(n_pre = w$n_pre, n_post = w$n_post, robust = robust,
       original = list(lb = as.numeric(original$lb), ub = as.numeric(original$ub)),
       significant_original = significant, target = s$honest_target,
       target_label = sprintf("average of post-period effects e=%d..%d", min(w$post), max(w$post)),
       l_vec = as.list(l_vec), breakdown_M = bd$breakdown_M, breakdown_censored = bd$breakdown_censored)
})

# ## Main

needs_sa <- function(label, sa_fit) {
  list(ok = FALSE, value = NULL, warnings = character(0),
       error = sprintf("%s needs the SA event study: %s", label, sa_fit$error %||% "unavailable"))
}

audit_dataset <- function(ds) {
  started <- Sys.time()
  df <- read_panel(ds)
  cat(sprintf("[%s] steps 1-2...\n", ds$name)); flush.console()
  s1 <- step1_recipe(df, ds)
  s2 <- step2_recipe(df, ds)
  cat(sprintf("[%s] step 3...\n", ds$name)); flush.console()
  sa_fit <- run_block("sa-fit", fit_sa(df, ds))
  s3 <- step3_recipe(df, ds, sa_fit)
  es <- if (sa_fit$ok) run_block("sa-event-study", sa_event_study(sa_fit$value, ds$settings$event_window)) else sa_fit
  cat(sprintf("[%s] steps 4-5...\n", ds$name)); flush.console()
  s4 <- if (es$ok) step4_recipe(es$value, ds) else needs_sa("power", es)
  s5 <- if (es$ok) step5_recipe(es$value, ds) else needs_sa("honest", es)
  list(name = ds$name, title = ds$title, csv = ds$csv, step1 = s1, step2 = s2, step3 = s3,
       step4 = s4, step5 = s5, elapsed_seconds = as.numeric(difftime(Sys.time(), started, units = "secs")))
}

write_output <- function(results, output_path) {
  tmp <- paste0(output_path, ".partial")
  jsonlite::write_json(list(
    generated_at = format(Sys.time(), "%Y-%m-%dT%H:%M:%OS3Z", tz = "UTC"),
    r_version = R.version.string,
    packages = as.list(vapply(REQUIRED_PACKAGES, function(p) as.character(utils::packageVersion(p)), "")),
    results = results), tmp, auto_unbox = TRUE, na = "null", digits = NA, null = "null")
  file.rename(tmp, output_path)
}

main <- function(args) {
  if (length(args) != 2) stop("usage: audit-skill-recipes.R <config.json> <output.json>", call. = FALSE)
  config <- jsonlite::read_json(args[1], simplifyVector = FALSE)
  if (length(config$datasets) == 0) stop("config has no datasets", call. = FALSE)
  results <- list()
  for (raw in config$datasets) {
    ds <- validate_dataset(raw)
    cat(sprintf("\n### %s ###\n", ds$name))
    results[[ds$name]] <- tryCatch(audit_dataset(ds), error = function(e) {
      list(name = ds$name, title = ds$title, csv = ds$csv, error = conditionMessage(e))
    })
    write_output(results, args[2])
  }
  cat(sprintf("\nWrote: %s\n", args[2]))
}

main(commandArgs(trailingOnly = TRUE))
