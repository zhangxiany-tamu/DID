#!/usr/bin/env Rscript
# Run R recipes that the skill's step guides ask an agent to copy, and check
# them against the packages and against the MCP. The contract tests cover the
# MCP's own R; the guides hold separate copies, which can drift on their own
# (did 2.5.0 changed how the clustered covariance is formed).
# Run from any directory, including by absolute path:
#   Rscript mcp/scripts/test-guide-recipes.R
#
# ## Contents
# - [Setup](#setup)
# - [Reading recipes from the guides](#reading-recipes-from-the-guides)
# - [CS event-study covariance](#cs-event-study-covariance)
# - [Robustness grid](#robustness-grid)

# ## Setup
# Rscript encodes spaces in the script path as "~+~"; decode before resolving.
script_arg <- grep("^--file=", commandArgs(FALSE), value = TRUE)
script_path <- gsub("~+~", " ", sub("^--file=", "", script_arg[[1]]), fixed = TRUE)
mcp_dir <- dirname(dirname(normalizePath(script_path, mustWork = TRUE)))
repo_dir <- dirname(mcp_dir)
for (file in c("object_store.R", "step1_load_panel.R", "step1_recode.R", "step1_profile.R",
               "step1_checks.R", "step3_common.R", "step3_estimators.R",
               "step3_extractors.R", "step3_dispatch.R", "step3_robustness.R")) {
  source(file.path(mcp_dir, "r", file))
}
`%||%` <- function(x, y) if (is.null(x)) y else x
run_with_capture <- function(id, fn) fn()
assert <- function(ok, message) if (!isTRUE(ok)) stop(message, call. = FALSE)
same <- function(actual, expected, message) {
  assert(isTRUE(all.equal(actual, expected, tolerance = 1e-10, check.attributes = FALSE)),
         message)
}
suppressPackageStartupMessages(library(did))
n_checks <- 0L
passed <- function(message) {
  n_checks <<- n_checks + 1L
  cat("PASS:", message, "\n")
}

# ## Reading recipes from the guides
# The one ```r block of a step guide that contains `marker`.
guide_block <- function(guide, marker) {
  lines <- readLines(file.path(repo_dir, "skill", "references", guide), warn = FALSE)
  starts <- grep("^```r\\s*$", lines)
  ends <- grep("^```\\s*$", lines)
  blocks <- vapply(starts, function(s) {
    paste(lines[(s + 1L):(ends[ends > s][1] - 1L)], collapse = "\n")
  }, character(1))
  found <- blocks[grepl(marker, blocks, fixed = TRUE)]
  assert(length(found) == 1L, sprintf("%s: expected one R block containing '%s', found %d",
                                      guide, marker, length(found)))
  found[[1]]
}

# Evaluates a recipe in a fresh environment holding `objects`; returns it.
run_recipe <- function(code, objects = list()) {
  env <- list2env(objects, envir = new.env(parent = globalenv()))
  eval(parse(text = code), envir = env)
  env
}

drop_reference <- function(V, egt, reference = -1) {
  keep <- egt != reference
  V[keep, keep, drop = FALSE]
}

# ## CS event-study covariance
# Step 3's recipe takes `cs_out` (att_gt) and `cs_es` (dynamic aggte) and
# leaves `V`, clustering as the installed did does. Step 5 repeats the helper
# inside a full script on did::mpdta.
step3 <- guide_block("did-step-3-estimation.md", "cs_event_vcov <- function")
step5 <- guide_block("did-step-5-sensitivity-inference.md", "cs_event_vcov <- function")
did_sums <- utils::packageVersion("did") >= "2.5.0"

panel <- read.csv(file.path(mcp_dir, "test", "fixtures", "mpdta.csv"))
panel$state <- panel$countyreal %/% 1000
schema <- list(id_var = "countyreal", time_var = "year", treat_timing_var = "first.treat")

for (bstrap in c(FALSE, TRUE)) {
  for (clustered in c(FALSE, TRUE)) {
    label <- sprintf("bstrap = %s, %s", bstrap, if (clustered) "clustered by state" else "unit level")
    params <- list(outcome_var = "lemp", bstrap = bstrap, cband = FALSE, seed = 11)
    if (clustered) params$cluster_var <- "state"
    cs_out <- suppressMessages(suppressWarnings(est_cs(panel, schema, params, "guide_cs")$r_object))
    cs_es <- suppressWarnings(did::aggte(cs_out, type = "dynamic", bstrap = FALSE, cband = FALSE))
    V <- run_recipe(step3, list(cs_out = cs_out, cs_es = cs_es))$V
    mcp <- extract_event_study(cs_out)
    same(mcp$tVec, cs_es$egt[cs_es$egt != -1], sprintf("event times differ (%s)", label))
    same(drop_reference(V, cs_es$egt), mcp$sigma,
         sprintf("step 3 recipe and the MCP give different covariances (%s)", label))
    # did's own analytical standard errors: unit level always, clustered from 2.5.0.
    if (!bstrap && (!clustered || did_sums)) {
      keep <- cs_es$egt != -1
      same(sqrt(diag(V))[keep], cs_es$se.egt[keep],
           sprintf("step 3 recipe differs from did's standard errors (%s)", label))
    }
    # Step 5's copy of the helper agrees whenever the recipe clusters.
    uses_cluster <- clustered && (did_sums || bstrap)
    helper5 <- run_recipe(sub("(?s)betahat <- .*$", "", step5, perl = TRUE))$cs_event_vcov
    same(helper5(cs_es, cluster = if (uses_cluster) cs_out$DIDparams$cluster_vector), V,
         sprintf("the step 3 and step 5 helpers differ (%s)", label))
    passed(sprintf("CS covariance recipe matches the MCP and did (%s)", label))
  }
}

# Step 5's full script runs on did::mpdta at the unit level.
script5 <- suppressWarnings(run_recipe(step5))
same(drop_reference(script5$sigma, script5$es$egt),
     extract_event_study(suppressWarnings(
       est_cs(panel, schema, list(outcome_var = "lemp", bstrap = FALSE, cband = FALSE),
              "guide_cs5")$r_object))$sigma,
     "step 5 script and the MCP give different covariances")
assert(identical(script5$ref, -1), "step 5 script: reference period is not -1")
passed("step 5 script matches the MCP covariance")

# ## Robustness grid
# Step 3's grid recipe loops over att_gt arguments on did::mpdta; each row must
# equal the did_robustness row with the same change (labels are prefixes),
# including whether it keeps the main specification's target.
grid_code <- guide_block("did-step-3-estimation.md", "grid_row <- function")
recipe <- suppressMessages(suppressWarnings(run_recipe(grid_code)))$grid
mpdta_state <- did::mpdta
mpdta_state$state <- mpdta_state$countyreal %/% 1000
store_object("guide_grid_panel", mpdta_state)
tool <- suppressMessages(suppressWarnings(dispatch_robustness(1L, list(
  panel_id = "guide_grid_panel", id_var = "countyreal", time_var = "year",
  treat_timing_var = "first.treat", outcome_var = "lemp", xformla_vars = list("lpop"),
  cluster_var = "state",
  vary = list("control_group", "anticipation", "covariates", "est_method", "cluster",
              "drop_cohort")))$result))
assert(nrow(recipe) == length(tool$rows),
       sprintf("grid recipe has %d rows, did_robustness %d", nrow(recipe), length(tool$rows)))
for (i in seq_len(nrow(recipe))) {
  label <- recipe$change[[i]]
  hit <- Filter(function(r) startsWith(r$change, label), tool$rows)
  assert(length(hit) == 1L, sprintf("grid recipe row '%s' has no single did_robustness row", label))
  assert(is.na(recipe$error[[i]]) && identical(hit[[1]]$status, "ok"),
         sprintf("grid row '%s' failed: %s", label, recipe$error[[i]] %||% hit[[1]]$message))
  same(c(recipe$att[[i]], recipe$se[[i]]), c(hit[[1]]$att, hit[[1]]$se),
       sprintf("grid recipe row '%s' differs from did_robustness", label))
  assert(identical(recipe$same_target[[i]], hit[[1]]$same_target) &&
           identical(recipe$cohorts[[i]], paste(unlist(hit[[1]]$cohorts), collapse = " ")),
         sprintf("grid recipe row '%s' and did_robustness disagree on the target", label))
}
assert(sum(!recipe$same_target) == 4L, "the recipe should mark four rows with another target")
passed(sprintf("robustness grid recipe matches did_robustness on all %d rows", nrow(recipe)))
print(recipe[, c("change", "att", "se", "same_target")], row.names = FALSE, digits = 4)

cat(sprintf("All %d guide recipe checks passed (did %s).\n", n_checks,
            as.character(utils::packageVersion("did"))))
