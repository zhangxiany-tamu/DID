#!/usr/bin/env Rscript
# Contracts for the did_robustness grid: every row equals the direct estimate
# with that row's arguments, rows say whether they keep the base's target,
# skips say why, and the base-period note holds.
# Run from any directory, including by absolute path:
#   Rscript mcp/scripts/test-robustness-contracts.R
#
# ## Contents
# - [Setup](#setup)
# - [Rows equal direct estimates](#rows-equal-direct-estimates)
# - [Covariates and estimation method](#covariates-and-estimation-method)
# - [Clustering and cohorts](#clustering-and-cohorts)
# - [Targets](#targets)
# - [Skips, errors and the summary](#skips-errors-and-the-summary)

# ## Setup
# Rscript encodes spaces in the script path as "~+~"; decode before resolving.
script_arg <- grep("^--file=", commandArgs(FALSE), value = TRUE)
script_path <- gsub("~+~", " ", sub("^--file=", "", script_arg[[1]]), fixed = TRUE)
mcp_dir <- dirname(dirname(normalizePath(script_path, mustWork = TRUE)))
for (file in c("object_store.R", "step1_load_panel.R", "step1_recode.R", "step1_profile.R",
               "step1_checks.R", "step3_common.R", "step3_estimators.R",
               "step3_extractors.R", "step3_dispatch.R", "step3_robustness.R")) {
  source(file.path(mcp_dir, "r", file))
}
`%||%` <- function(x, y) if (is.null(x)) y else x
run_with_capture <- function(id, fn) fn()
assert <- function(ok, message) if (!isTRUE(ok)) stop(message, call. = FALSE)
same <- function(actual, expected, message) {
  assert(isTRUE(all.equal(actual, expected, tolerance = 1e-10, check.attributes = FALSE)), message)
}
assert_error <- function(expr, pattern) {
  error <- tryCatch({ force(expr); NULL }, error = identity)
  assert(inherits(error, "error") && grepl(pattern, conditionMessage(error)),
         paste("Expected error matching", pattern))
}
n_checks <- 0L
passed <- function(message) {
  n_checks <<- n_checks + 1L
  cat("PASS:", message, "\n")
}

panel <- read.csv(file.path(mcp_dir, "test", "fixtures", "mpdta.csv"))
panel$state <- panel$countyreal %/% 1000
store_object("panel_mpdta", panel)
schema <- list(id_var = "countyreal", time_var = "year", treat_timing_var = "first.treat",
               outcome_var = "lemp")
# modifyList, not c(): c() keeps both copies of an overridden argument and
# R reads the first.
request <- function(...) {
  utils::modifyList(list(panel_id = "panel_mpdta", id_var = "countyreal", time_var = "year",
                         treat_timing_var = "first.treat", outcome_var = "lemp",
                         bstrap = FALSE, cband = FALSE), list(...))
}
grid <- function(...) suppressWarnings(dispatch_robustness(1L, request(...))$result)
direct <- function(estimator, data = panel, ...) {
  params <- request(...)
  suppressWarnings(run_estimator(estimator, data, schema, params, "direct_check")$std$overall)
}
row_named <- function(result, change) {
  hit <- Filter(function(r) identical(r$change, change), result$rows)
  assert(length(hit) == 1L, sprintf("no single row '%s'", change))
  hit[[1]]
}
matches <- function(row, overall, label) {
  assert(identical(row$status, "ok"), sprintf("%s: status %s (%s)", label, row$status,
                                              row$message %||% ""))
  same(c(row$att, row$se), c(overall$att, overall$se), sprintf("%s differs from the direct run", label))
}

# ## Rows equal direct estimates
default_grid <- grid()
base <- default_grid$rows[[1]]
assert(identical(base$dimension, "base"), "the first row is not the base")
matches(base, direct("cs"), "base row")
same(base$diff_from_base, 0, "base diff_from_base is not 0")
for (est in c("sa", "bjs", "did2s", "staggered")) {
  matches(row_named(default_grid, paste("estimator =", est)), direct(est), paste("estimator", est))
}
matches(row_named(default_grid, "control_group = nevertreated (base: notyettreated)"),
        direct("cs", control_group = "nevertreated"), "control_group row")
matches(row_named(default_grid, "anticipation = 1 (base: 0)"),
        direct("cs", anticipation = 1L), "anticipation row")
passed("estimator, control_group and anticipation rows equal direct estimates")

# The seeded bootstrap gives the base row the same standard error as did_estimate.
boot <- suppressWarnings(dispatch_robustness(1L, request(bstrap = TRUE, seed = 7L,
                                                          vary = list("control_group")))$result)
assert(identical(boot$rows[[1]]$status, "ok") && is.numeric(boot$rows[[1]]$se),
       "bootstrap base row did not run")
same(boot$rows[[1]]$se,
     suppressWarnings(run_estimator("cs", panel, schema, request(bstrap = TRUE, seed = 7L),
                                    "direct_boot")$std$overall$se),
     "bootstrap base row differs from a direct run with the same seed")
passed("seeded bootstrap rows reproduce did_estimate")

# The note says the base period leaves the overall ATT unchanged.
same(direct("cs", base_period = "varying")$att, direct("cs")$att,
     "base_period changed the cs overall ATT")
passed("base_period leaves the cs overall ATT unchanged")

# ## Covariates and estimation method
cov_grid <- grid(xformla_vars = list("lpop"), vary = list("covariates", "est_method", "estimator"))
matches(cov_grid$rows[[1]], direct("cs", xformla_vars = list("lpop")), "base row with covariates")
matches(row_named(cov_grid, "no covariates (base: lpop)"), direct("cs"), "no-covariates row")
for (method in c("ipw", "reg")) {
  matches(row_named(cov_grid, sprintf("est_method = %s (base: dr)", method)),
          direct("cs", xformla_vars = list("lpop"), est_method = method), paste("est_method", method))
}
skip <- row_named(cov_grid, "estimator = staggered")
assert(identical(skip$status, "skipped") && grepl("no covariates", skip$message),
       "staggered with covariates was not skipped")
passed("covariate and est_method rows equal direct estimates; staggered skipped")

# ## Clustering and cohorts
cl <- row_named(default_grid, "cluster_var = state (base: countyreal)")
matches(cl, direct("cs", cluster_var = "state"), "cluster row")
same(cl$att, base$att, "the cluster row changed the ATT")
assert(identical(cl$cluster_var, "state"), "cluster row does not report its cluster variable")
state_grid <- grid(cluster_var = "state", vary = list("cluster"))
matches(row_named(state_grid, "cluster_var = countyreal (base: state)"), direct("cs"),
        "unit-level cluster row")
passed("cluster rows: assignment level found, standard error only")

cohort_grid <- grid(vary = list("drop_cohort"))
for (g in c(2004, 2006, 2007)) {
  keep <- panel$first.treat != g
  n_dropped <- length(unique(panel$countyreal[!keep]))
  row <- row_named(cohort_grid, sprintf("without cohort %d (%d units)", g, n_dropped))
  matches(row, direct("cs", data = panel[keep, , drop = FALSE]), paste("without cohort", g))
  same(row$dropped_cohort, g, "dropped_cohort not reported")
}
assert(any(grepl("different", unlist(cohort_grid$notes))), "drop_cohort note missing")
passed("leave-one-cohort-out rows equal direct estimates on the reduced panel")

# ## Targets
# Rows that keep the base's cohorts at every post-treatment event time keep
# its target; leaving a cohort out does not, nor does anticipation = 1 on
# mpdta, which loses cohort 2004 (first treated one period after 2003).
cohorts_of <- function(row) as.numeric(unlist(row$cohorts))
assert(isTRUE(base$same_target) && identical(cohorts_of(base), c(2004, 2006, 2007)),
       "the base row does not keep its own target")
for (change in c(paste("estimator =", c("sa", "bjs", "did2s", "staggered")),
                 "control_group = nevertreated (base: notyettreated)",
                 "cluster_var = state (base: countyreal)")) {
  assert(isTRUE(row_named(default_grid, change)$same_target), paste(change, "lost the target"))
}
ant <- row_named(default_grid, "anticipation = 1 (base: 0)")
assert(identical(ant$same_target, FALSE) && identical(cohorts_of(ant), c(2006, 2007)),
       "the anticipation row does not report its lost cohort")
ant_note <- grep("^anticipation = k", unlist(default_grid$notes), value = TRUE)
assert(length(ant_note) == 1L &&
         grepl(sprintf("Row %d leaves out cohort(s) 2004", ant$row), ant_note, fixed = TRUE) &&
         grepl("without cohort 2004", ant_note, fixed = TRUE),
       "the anticipation note does not name the lost cohort")
for (g in c(2004, 2006, 2007)) {
  row <- Filter(function(r) isTRUE(as.numeric(r$dropped_cohort) == g), cohort_grid$rows)[[1]]
  assert(identical(row$same_target, FALSE) && !g %in% cohorts_of(row),
         paste("the row without cohort", g, "keeps the base's target"))
}
s <- default_grid$summary
estimated <- Filter(function(r) identical(r$status, "ok"), default_grid$rows)
keep <- Filter(function(r) isTRUE(r$same_target), estimated)
same(c(s$same_target$att_min, s$same_target$att_max),
     range(vapply(keep, function(r) r$att, numeric(1))), "same-target range is wrong")
assert(identical(unlist(s$other_target$rows), ant$row) && s$n_target_unknown == 0L &&
         s$same_target$n + s$other_target$n == length(estimated),
       "the summary does not split the rows by target")
same(s$same_target$max_abs_diff_from_base,
     max(abs(vapply(keep, function(r) r$att - base$att, numeric(1)))), "max_abs_diff_from_base")
assert(is.null(s$other_target$max_abs_diff_from_base), "other_target reports a distance from the base")
passed("rows that keep the base's cohorts are summarized apart from the others")

# With anticipation = 1 in the base, the base leaves out cohort 2004 and the
# anticipation = 0 row includes it: the note must say so that way round.
ant_base <- grid(anticipation = 1L, vary = list("anticipation"))
ant_row <- ant_base$rows[[2]]
assert(identical(ant_row$same_target, FALSE) && identical(cohorts_of(ant_row), c(2004, 2006, 2007)),
       "the anticipation = 0 row of an anticipation = 1 base")
ant_base_note <- grep("^anticipation = k", unlist(ant_base$notes), value = TRUE)
assert(length(ant_base_note) == 1L &&
         grepl("Row 2 also estimates cohort(s) 2004, which the base leaves out", ant_base_note, fixed = TRUE) &&
         grepl("anticipation = 0 without cohort(s) 2004", ant_base_note, fixed = TRUE),
       "the note for an anticipation = 1 base points the wrong way")
passed("the anticipation note says which of the two left a cohort out")

# Significance changes compare where each 95% CI lies; a row without an
# interval is not listed.
fake <- function(row, lb, ub, att = (lb + ub) / 2) list(row = row, att = att, ci_lower = lb, ci_upper = ub)
block <- estimate_block(list(fake(1, -0.08, -0.01), fake(2, -0.05, 0.01), fake(3, 0.01, 0.05),
                             list(row = 4, att = -0.03, ci_lower = NULL, ci_upper = NULL)),
                        fake(1, -0.08, -0.01), diff = TRUE)
assert(identical(unlist(block$rows_changing_significance), c(2L, 3L)) && block$n_opposite_sign == 1L,
       "rows_changing_significance misses a side change or lists a row without an interval")
assert(identical(base$ci_side, "below") && identical(s$base_ci_side, "below"), "ci_side of the base")
# Without a base estimate, or with a base of exactly 0, no distance or sign is reported.
no_base <- estimate_block(list(fake(2, -0.05, 0.01)), list(row = 1, att = NULL), diff = TRUE)
zero_base <- estimate_block(list(fake(2, -0.05, 0.01)), fake(1, -0.01, 0.01, att = 0), diff = TRUE)
assert(is.null(no_base$max_abs_diff_from_base) && is.null(no_base$n_opposite_sign) &&
         is.null(zero_base$n_opposite_sign) && identical(zero_base$max_abs_diff_from_base, 0.02),
       "the summary reports a distance or sign without a usable base estimate")
passed("significance changes compare where the interval lies")

# ## Skips, errors and the summary
sa_grid <- grid(estimator = "sa", vary = list("control_group", "anticipation", "est_method"))
matches(sa_grid$rows[[1]], direct("sa"), "sa base row")
assert(all(vapply(sa_grid$rows[-1], function(r) identical(r$status, "skipped"), logical(1))),
       "cs-only dimensions ran for an sa base")
staggered_grid <- grid(estimator = "staggered", vary = list("cluster"))
assert(identical(staggered_grid$rows[[2]]$status, "skipped"), "staggered cluster row was not skipped")
assert(identical(skip$estimator, "staggered"), "a skipped estimator row does not name its estimator")
passed("dimensions that do not apply are skipped with a reason")

# Without never-treated units, "nevertreated" means the last-treated cohort
# (2007): the row says so and keeps the target. anticipation = 1 leaves cs no
# estimable cell there, so its row fails on its own and the others still run.
store_object("panel_no_never", panel[panel$first.treat != 0, , drop = FALSE])
no_never <- grid(panel_id = "panel_no_never", vary = list("control_group", "anticipation", "estimator"))
cg <- no_never$rows[[which(vapply(no_never$rows, function(r) r$dimension, "") == "control_group")]]
assert(identical(cg$change, "control_group = nevertreated, i.e. the last-treated cohort 2007 (base: notyettreated)") &&
         identical(cg$control_group, "last_treated_cohort") && isTRUE(cg$same_target),
       "the control_group row without never-treated units is not labelled as the last-treated cohort")
failed <- Filter(function(r) identical(r$status, "error"), no_never$rows)
assert(length(failed) == 1L && identical(failed[[1]]$dimension, "anticipation") &&
         nzchar(failed[[1]]$message), "the failing anticipation row is not reported with its message")
assert(no_never$summary$n_error == 1L && identical(no_never$rows[[1]]$status, "ok") &&
         any(vapply(no_never$rows, function(r) identical(r$dimension, "estimator") &&
                      identical(r$status, "ok"), logical(1))),
       "one failing row stopped the others")
passed("without never-treated units: the comparison cohort is named; a failing row stands alone")

# Only cs and sa keep the last-treated cohort as the comparison group; the
# drop_cohort note says so only for them. Rows that report no composition
# have an unknown target, which a note explains.
cs_nn_drop <- grid(panel_id = "panel_no_never", vary = list("drop_cohort"))
bjs_nn_drop <- grid(panel_id = "panel_no_never", estimator = "bjs", vary = list("drop_cohort"))
control_sentence <- "last-treated cohort (2007) is the comparison group"
assert(any(grepl(control_sentence, unlist(cs_nn_drop$notes), fixed = TRUE)) &&
         !any(grepl(control_sentence, unlist(bjs_nn_drop$notes), fixed = TRUE)),
       "the comparison-cohort sentence does not follow the base estimator")
unknown <- Filter(function(r) identical(r$status, "ok") && is.null(r$same_target), no_never$rows)
assert(length(unknown) >= 1L && no_never$summary$n_target_unknown == length(unknown) &&
         any(grepl("same_target: null", unlist(no_never$notes), fixed = TRUE)),
       "rows with an unknown target are not explained")
# Units first treated after the last period are never treated within the panel:
# they are not a cohort to leave out.
late_panel <- panel
late_ids <- unique(late_panel$countyreal[late_panel$first.treat == 0])[1:40]
late_panel$first.treat[late_panel$countyreal %in% late_ids] <- 2010
store_object("panel_late", late_panel)
late_grid <- grid(panel_id = "panel_late", vary = list("drop_cohort"))
assert(identical(vapply(late_grid$rows[-1], function(r) as.numeric(r$dropped_cohort), numeric(1)),
                 c(2004, 2006, 2007)), "a cohort first treated after the last period got a drop_cohort row")
passed("edge cases: comparison-cohort note by estimator, unknown targets, cohorts after the panel")

# staggered cannot cluster: with a base clustered by state its row says so.
state_estimators <- grid(cluster_var = "state", vary = list("estimator"))
stag <- row_named(state_estimators, "estimator = staggered")
assert(identical(stag$clustering_applied, FALSE) &&
         any(grepl("staggered cannot cluster", unlist(state_estimators$notes))),
       "the unclustered staggered row is not flagged")
passed("the staggered row's unclustered standard error is flagged")

assert_error(dispatch_robustness(1L, request(vary = list("base_period"))), "unknown dimension")
assert_error(suppressWarnings(dispatch_robustness(1L, request(outcome_var = "no_such_column"))),
             "base specification failed")
bad <- request(vary = list("estimator"))
bad$xformla_vars <- list("no_such_covariate")
assert_error(suppressWarnings(dispatch_robustness(1L, bad)), "base specification failed")
assert(!any(grepl("^robustness_scratch", list_object_ids())), "a scratch estimate was left stored")
passed("bad requests fail clearly and no scratch estimate is left stored")

# Rows are scratch objects: kept in memory, never written to the session folder.
session_dir <- tempfile("robustness-session-")
written <- character()
persist_to_disk <- persist_object
persist_object <- function(id, obj, dir = object_session_dir()) {
  if (!is.null(dir) && !isTRUE(.store_scope$memory_only)) written <<- c(written, id)
  persist_to_disk(id, obj, dir)
}
Sys.setenv(DID_MCP_SESSION_DIR = session_dir)
store_object("panel_on_disk", panel)
invisible(grid(vary = list("control_group")))
Sys.unsetenv("DID_MCP_SESSION_DIR")
persist_object <- persist_to_disk
assert(identical(written, "panel_on_disk"), sprintf("written to disk: %s", paste(written, collapse = ", ")))
assert(identical(list.files(session_dir), "panel_on_disk.rds"), "the session folder holds scratch files")
passed("grid rows stay in memory; the session folder holds only real handles")

assert(s$n_rows == length(default_grid$rows) && s$n_ok == length(estimated) &&
         s$n_ok + s$n_error + s$n_skipped == s$n_rows, "summary counts are wrong")
assert(grepl("specification searching", default_grid$notes[[1]]), "the first note is not the warning")
json <- jsonlite::toJSON(default_grid, auto_unbox = TRUE, null = "null", na = "string",
                         force = TRUE, digits = NA)
assert(!grepl('"NA"', json), "a grid field serialized as the string NA")
passed("summary matches the rows and the grid serializes without NA strings")

cat(sprintf("All %d robustness contract checks passed (did %s).\n", n_checks,
            as.character(utils::packageVersion("did"))))
