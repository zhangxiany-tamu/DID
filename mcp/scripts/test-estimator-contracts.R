#!/usr/bin/env Rscript
# Verify statistical contracts against package results, not frozen estimates.
# Run from any directory, including by absolute path:
#   Rscript mcp/scripts/test-estimator-contracts.R
#
# ## Contents
# - [Setup](#setup)
# - [Never-treated recoding](#never-treated-recoding)
# - [BJS package parity](#bjs-package-parity)
# - [did2s covariance](#did2s-covariance)
# - [CS contracts](#cs-contracts)
# - [did2s and BJS contracts](#did2s-and-bjs-contracts)
# - [Covariates, IDs, staggered](#covariates-ids-staggered)
# - [Clusters and event-time composition](#clusters-and-event-time-composition)

# ## Setup
# Rscript encodes spaces in the script path as "~+~" ("My Drive" ->
# "My~+~Drive"); decode before resolving so absolute-path runs work.
script_arg <- grep("^--file=", commandArgs(FALSE), value = TRUE)
script_path <- gsub("~+~", " ", sub("^--file=", "", script_arg[[1]]), fixed = TRUE)
mcp_dir <- dirname(dirname(normalizePath(script_path, mustWork = TRUE)))
for (file in c("object_store.R", "step1_load_panel.R", "step1_recode.R", "step1_profile.R",
               "step1_checks.R", "step3_common.R", "step3_estimators.R",
               "step3_extractors.R", "step3_dispatch.R", "step6_drdid.R")) {
  source(file.path(mcp_dir, "r", file))
}
`%||%` <- function(x, y) if (is.null(x)) y else x
run_with_capture <- function(id, fn) fn()
assert <- function(ok, message) if (!isTRUE(ok)) stop(message, call. = FALSE)
same <- function(actual, expected, message) {
  assert(isTRUE(all.equal(actual, expected, tolerance = 1e-10,
                         check.attributes = FALSE)), message)
}
assert_error <- function(expr, pattern) {
  error <- tryCatch({ force(expr); NULL }, error = identity)
  assert(inherits(error, "error") && grepl(pattern, conditionMessage(error)),
         paste("Expected error matching", pattern))
}

# ## Never-treated recoding
long <- expand.grid(id = 1:5, year = 1980:2020)
long$g <- c(1981, 0, NA, Inf, 2030)[long$id]
known_never <- long$id %in% 2:4
legacy <- recode_never_treated(long, "g", "max_plus_10", time_var = "year")
assert(all(legacy$g[known_never] > max(long$year)), "Sentinel lies inside sample")
assert(all(legacy$g[known_never] != 2030), "Sentinel collides with a real cohort")
same(legacy$g[!known_never], long$g[!known_never], "Real cohorts were changed")
same(long$g[long$id == 2], rep(0, 41), "Source panel was modified")
for (target in c("zero", "na", "inf")) {
  back <- recode_never_treated(legacy, "g", target)
  expected <- switch(target, zero = 0, na = NA_real_, inf = Inf)
  same(back$g[known_never], rep(expected, sum(known_never)), "Round-trip lost identity")
  same(back$g[!known_never], long$g[!known_never], "Round-trip changed real cohorts")
}
scratch <- tempfile(fileext = ".rds")
saveRDS(legacy, scratch)
restored <- readRDS(scratch)
unlink(scratch)
same(never_treated_rows(restored, "g"), known_never, "RDS lost sentinel provenance")
same(coerce_never_treated_for_estimator(restored, "g", "bjs")$g[known_never],
     rep(0, sum(known_never)), "BJS did not recover recorded never-treated units")
assert(length(summarize_cohort_sizes(legacy, "g", "id")) == 2L,
       "Cohort summary includes the generated sentinel")
invisible(capture.output(profile <- profile_did_design(legacy, "id", "year", "g")))
assert(profile$never_treated == 3L && profile$n_cohorts == 2L,
       "Profiling lost never-treated identity")
future <- suppressWarnings(check_future_treatment(legacy, "id", "year", "g"))
same(unname(future), "5", "Generated sentinel was flagged as real future treatment")
all_never <- data.frame(year = 2000:2002, g = c(0, NA, Inf))
all_legacy <- recode_never_treated(all_never, "g", "max_plus_10", "year")
same(all_legacy$g, rep(2012, 3), "All-never-treated recode is not finite")
assert_error(recode_never_treated(all_never, "g", "max_plus_10"), "time_var")
raw_future <- data.frame(year = 2000:2002, g = rep(2012, 3))
same(coerce_never_treated_for_estimator(raw_future, "g", "bjs")$g,
     raw_future$g, "An imported finite cohort was guessed to be never-treated")
cat("PASS: never-treated identity and finite-sentinel round-trips\n")

# ## BJS package parity
for (pkg in c("didimputation", "did2s")) {
  if (!requireNamespace(pkg, quietly = TRUE)) stop("Contract test needs ", pkg)
}
panel <- read.csv(file.path(mcp_dir, "test", "fixtures", "mpdta.csv"))
schema <- list(id_var = "countyreal", time_var = "year",
               treat_timing_var = "first.treat")
params <- list(outcome_var = "lemp", min_e = -3, max_e = 3)
reference <- didimputation::did_imputation(
  data = panel, yname = "lemp", gname = "first.treat", tname = "year",
  idname = "countyreal", horizon = TRUE, pretrends = -3:-1)
bjs <- est_bjs(panel, schema, params, "estimate_bjs")
same(as.data.frame(bjs$r_object), as.data.frame(reference),
     "BJS wrapper differs from package's documented zero-coding path")
mixed <- panel
never_ids <- unique(mixed$countyreal[mixed$first.treat == 0])
mixed$first.treat[mixed$countyreal %in% never_ids[seq_along(never_ids) %% 2 == 0]] <- NA
mixed$first.treat[mixed$countyreal %in% never_ids[seq_along(never_ids) %% 2 == 1]] <- Inf
finite <- recode_never_treated(mixed, "first.treat", "max_plus_10", "year")
bjs_finite <- est_bjs(finite, schema, params, "estimate_bjs_finite")
same(as.data.frame(bjs_finite$r_object), as.data.frame(reference),
     "BJS changed after recorded finite-sentinel recoding")
cat("PASS: BJS matches direct package results across never-treated conventions\n")

# ## did2s covariance
d2 <- est_did2s(panel, schema, params, "estimate_did2s")
es <- extract_event_study(d2$r_object)
nms <- names(coef(d2$r_object))
nms <- nms[!is.na(parse_event_times(nms))]
V <- vcov(d2$r_object)[nms, nms, drop = FALSE]
same(es$sigma, V, "did2s extraction discarded or misaligned covariance")
assert(!es$sigma_is_diagonal_fallback, "did2s was incorrectly marked as diagonal fallback")
assert(any(abs(es$sigma[row(es$sigma) != col(es$sigma)]) > 1e-12),
       "Fixture no longer exercises off-diagonal covariance")
trim <- dispatch_extract_event_study(1, list(estimate_id = "estimate_did2s",
                                            handle_id = "event_trim", min_e = -2, max_e = 1))
kept <- es$tVec >= -2 & es$tVec <= 1
same(get_object("event_trim")$sigma, V[kept, kept, drop = FALSE],
     "Event-window trimming did not subset both covariance dimensions")

# A small named model isolates alignment and invalid-matrix behavior.
coef.contract_fit <- function(object, ...) object$beta
vcov.contract_fit <- function(object, ...) object$V
names3 <- c(".did2s_rel::-2", ".did2s_rel::0", ".did2s_rel::1")
V3 <- matrix(c(2, .2, .3, .2, 3, .4, .3, .4, 4), 3,
             dimnames = list(names3, names3))
fake <- structure(list(beta = setNames(c(.1, .3, .5), names3),
                       V = V3[c(3, 1, 2), c(2, 3, 1)]),
                  class = c("contract_fit", "fixest"))
same(extract_event_study(fake)$sigma, V3, "Covariance names were ignored")
bad <- fake
rownames(bad$V)[1] <- "unmatched"
assert_error(extract_event_study(bad), "cannot be matched")
bad <- fake
bad$V[1, 1] <- NA_real_
assert_error(extract_event_study(bad), "finite and symmetric")
zero <- fake
zero$V <- V3
zero$V[1, ] <- zero$V[, 1] <- 0
cleaned <- suppressWarnings(extract_event_study(zero))
same(cleaned$sigma, V3[-1, -1, drop = FALSE], "Dropping zero SE lost retained covariance")
same(cleaned$tVec, c(0L, 1L), "Dropping zero SE misaligned event times")
cat("PASS: did2s full covariance, named alignment, trimming, and invalid-matrix checks\n")

# ## CS contracts
suppressMessages(library(did))
cs_params <- list(outcome_var = "lemp", bstrap = TRUE, cband = TRUE, seed = 7)
cs <- est_cs(panel, schema, cs_params, "estimate_cs")
md <- cs$std$metadata
assert(identical(md$base_period, "universal"), "CS default base period is not universal")
same(md$seed_used, 7L, "seed_used not reported")
ref_row <- Filter(function(r) r$event_time == -1L, cs$std$event_study)[[1]]
assert(isTRUE(ref_row$is_reference) && ref_row$estimate == 0,
       "e = -1 is not flagged as the zero reference under the universal base period")
assert(identical(cs$std$ci_type, "uniform") && identical(md$ci_type, "uniform"),
       "cband + bootstrap did not report uniform CIs")
varying <- est_cs(panel, schema, list(outcome_var = "lemp", base_period = "varying",
                                      seed = 7), "estimate_cs_var")
assert(identical(varying$std$metadata$base_period, "varying"), "base_period=varying ignored")
assert(!any(vapply(varying$std$event_study, function(r) isTRUE(r$is_reference), logical(1))),
       "varying base period should have no reference row")
assert_error(est_cs(panel, schema, list(outcome_var = "lemp", base_period = "x"), "e"),
             "base_period")

es_cs <- extract_event_study(cs$r_object)
panel_num <- transform(panel, first.treat = as.numeric(first.treat))
mp_ref <- att_gt("lemp", "year", "countyreal", "first.treat", data = panel_num,
                 base_period = "universal", control_group = "notyettreated",
                 bstrap = FALSE, cband = FALSE)
if_ref <- aggte(mp_ref, type = "dynamic", bstrap = FALSE, cband = FALSE)
IF <- if_ref$inf.function$dynamic.inf.func.e
V_if <- crossprod(IF) / nrow(IF)^2
keep_e <- if_ref$egt != -1
same(es_cs$sigma, V_if[keep_e, keep_e], "CS sigma is not crossprod(IF)/n^2")
same(es_cs$tVec, as.integer(if_ref$egt[keep_e]), "CS reference period not excluded from tVec")
same(es_cs$betahat, if_ref$att.egt[keep_e], "CS betahat misaligned")
assert(!es_cs$sigma_is_diagonal_fallback && identical(es_cs$vcov_source, "influence_function"),
       "CS vcov_source/diagonal flag wrong")
corr <- stats::cov2cor(es_cs$sigma)
assert(max(abs(corr[upper.tri(corr)])) > 0.5, "CS vcov correlations unexpectedly small")
same(sqrt(diag(es_cs$sigma)), if_ref$se.egt[keep_e], "IF SEs differ from aggte analytical SEs")
# Clustering above the unit combines IF rows within clusters. With equal
# cluster sizes (10 units each) did's two rules agree: cluster sums over n^2
# (did >= 2.5.0) equal cluster means over G^2 (earlier versions).
clus <- rep(seq_len(50), length.out = nrow(IF))
V_cl <- cs_if_covariance(IF, clus)$V
same(V_cl, crossprod(rowsum(IF, clus, reorder = TRUE)) / nrow(IF)^2,
     "clustered IF covariance is not crossprod(cluster sums) / n^2")
same(cs_if_covariance(IF, clus, rule = "means")$V, V_cl,
     "equal-size clusters: the means and sums rules differ")
same(cs_if_covariance(IF, clus)$source, "influence_function_clustered", "cluster source")
trimmed <- dispatch_extract_event_study(1, list(estimate_id = "estimate_cs",
                                               handle_id = "es_cs_h"))
same(trimmed$result$vcov_source, "influence_function", "dispatch lost vcov_source")

# Uniform bands are at least as wide as pointwise ones under the same seed.
cs_pw <- est_cs(panel, schema, list(outcome_var = "lemp", bstrap = TRUE, cband = FALSE,
                                    seed = 7), "estimate_cs_pw")
assert(identical(cs_pw$std$ci_type, "pointwise"), "cband=FALSE should be pointwise")
width <- function(env) vapply(Filter(function(r) !isTRUE(r$is_reference), env$event_study),
                              function(r) r$ci_upper - r$ci_lower, numeric(1))
assert(all(width(cs$std) >= width(cs_pw$std) - 1e-12), "uniform CI narrower than pointwise")
assert(any(width(cs$std) > width(cs_pw$std) + 1e-6), "uniform CI not wider anywhere")

# Seeds: same seed reproduces bootstrap SEs; the default seed is reported.
again <- est_cs(panel, schema, cs_params, "estimate_cs_again")
same(vapply(again$std$event_study, `[[`, 0, "se"), vapply(cs$std$event_study, `[[`, 0, "se"),
     "same seed gave different bootstrap SEs")
other <- est_cs(panel, schema, modifyList(cs_params, list(seed = 8)), "estimate_cs_other")
assert(!isTRUE(all.equal(vapply(other$std$event_study, `[[`, 0, "se"),
                         vapply(cs$std$event_study, `[[`, 0, "se"))),
       "different seeds gave identical bootstrap SEs")
dflt <- run_estimator("cs", panel, schema, list(outcome_var = "lemp"), "estimate_cs_default")
same(dflt$std$metadata$seed_used, DID_DEFAULT_SEED, "default seed not reported")
assert_error(resolve_seed(list(seed = 1.5)), "integer")
cat("PASS: CS universal base, influence-function vcov, uniform bands, seeds\n")

# ## did2s and BJS contracts
d2_default <- fixest::getFixest_estimation()$fixef.rm
d2s_main <- est_did2s(panel, schema, list(outcome_var = "lemp"), "estimate_did2s_full")
same(fixest::getFixest_estimation()$fixef.rm, d2_default, "fixest settings not restored")
panel_d2 <- panel
panel_d2$treat <- as.integer(panel_d2$first.treat > 0 & panel_d2$year >= panel_d2$first.treat)
fixest::setFixest_estimation(fixef.rm = "none")
direct_static <- did2s::did2s(panel_d2, "lemp", first_stage = ~ 0 | countyreal + year,
                              second_stage = ~ i(treat, ref = FALSE), treatment = "treat",
                              cluster_var = "countyreal")
fixest::setFixest_estimation(fixef.rm = d2_default)
same(d2s_main$std$overall$att, unname(coef(direct_static)), "did2s static ATT differs from package")
same(d2s_main$std$overall$se, unname(fixest::se(direct_static)), "did2s static SE differs")
assert(abs(d2s_main$std$overall$att - (-0.0477)) < 5e-4, "did2s ATT not about -0.0477")
same(unname(nobs(direct_static)), 2500L, "did2s dropped rows (n != 2500)")
assert(d2s_main$std$metadata$n_obs == 2500L, "metadata n_obs != 2500")

win <- est_did2s(panel, schema, list(outcome_var = "lemp", min_e = -2, max_e = 1), "estimate_did2s_w")
rel <- ifelse(panel$first.treat > 0, panel$year - panel$first.treat, Inf)
n_out <- sum(is.finite(rel) & (rel < -2 | rel > 1))
same(win$std$metadata$n_event_window_dropped, as.integer(n_out), "window drop count wrong")
assert(any(grepl("outside the event window", unlist(win$std$metadata$warnings))),
       "window drop not surfaced as a warning")
assert(all(vapply(win$std$event_study, function(r) r$event_time >= -2 && r$event_time <= 1, logical(1))),
       "did2s event study not trimmed")
none <- est_did2s(panel, schema, list(outcome_var = "lemp"), "estimate_did2s_nw")
same(none$std$metadata$n_event_window_dropped, 0L, "spurious window drop")

bjs_main <- est_bjs(panel, schema, list(outcome_var = "lemp"), "estimate_bjs_static")
bjs_static <- as.data.frame(didimputation::did_imputation(
  data = panel, yname = "lemp", gname = "first.treat", tname = "year", idname = "countyreal"))
same(bjs_main$std$overall$att, bjs_static$estimate[1], "BJS overall != package static ATT")
same(bjs_main$std$overall$se, bjs_static$std.error[1], "BJS overall SE != package static SE")
unbal <- panel[-c(5, 77, 301, 1200), ]
assert(!panel_is_balanced(unbal, "countyreal", "year"), "fixture should be unbalanced")
bjs_unbal <- est_bjs(unbal, schema, list(outcome_var = "lemp"), "estimate_bjs_unbal")
assert(is.finite(bjs_unbal$std$overall$att), "BJS refused or failed on an unbalanced panel")
cat("PASS: did2s keeps all cohorts, static ATTs, window drop reported, BJS unbalanced\n")

# ## Covariates, IDs, staggered
assert_error(est_staggered(panel, schema, list(outcome_var = "lemp", xformla_vars = "lpop"), "s"),
             "no covariate support")
char_panel <- panel
char_panel$countyreal <- paste0("county_", panel$countyreal)
for (est in c("cs", "sa", "bjs", "did2s", "staggered")) {
  num <- run_estimator(est, panel, schema, list(outcome_var = "lemp", seed = 1), paste0("n_", est))
  chr <- run_estimator(est, char_panel, schema, list(outcome_var = "lemp", seed = 1), paste0("c_", est))
  same(chr$std$overall$att, num$std$overall$att, paste("character IDs changed", est, "ATT"))
}
enc <- encode_unit_ids(char_panel, "countyreal")
assert(is.integer(enc$countyreal) && identical(attr(enc, "did_id_map")$original[enc$countyreal],
                                              char_panel$countyreal), "id map does not round-trip")
assert(is.character(char_panel$countyreal), "encode_unit_ids mutated its input")
tmp_csv <- tempfile(fileext = ".csv")
write.csv(char_panel, tmp_csv, row.names = FALSE)
loaded <- dispatch_load_panel(1, list(path = tmp_csv, id_var = "countyreal", time_var = "year",
                                      treat_timing_var = "first.treat", handle_id = "panel_char"))
unlink(tmp_csv)
assert(isTRUE(loaded$result$id_encoded) && is.integer(get_object("panel_char")$countyreal) &&
       !is.null(attr(get_object("panel_char"), "did_id_map")), "load_panel did not encode IDs")

# staggered: a failing event-study call is reported, not swallowed.
real_staggered <- staggered::staggered
patched <- function(...) {
  args <- list(...)
  if (identical(args$estimand, "eventstudy")) stop("synthetic failure")
  real_staggered(...)
}
utils::assignInNamespace("staggered", patched, "staggered")
stag_fail <- tryCatch(est_staggered(panel, schema, list(outcome_var = "lemp"), "estimate_stag_f"),
                      finally = utils::assignInNamespace("staggered", real_staggered, "staggered"))
assert(any(grepl("synthetic failure", unlist(stag_fail$std$metadata$warnings))),
       "staggered event-study error was swallowed")

# Covariates: interacted with time (time-invariant) or direct (time-varying).
cov_panel <- panel
set.seed(3); cov_panel$tv <- rnorm(nrow(cov_panel))
cov_params <- list(outcome_var = "lemp", xformla_vars = list("lpop", "tv"))
cls <- classify_covariates(cov_panel, "countyreal", c("lpop", "tv"))
same(cls$time_invariant, "lpop", "time-invariant covariate misclassified")
same(cls$time_varying, "tv", "time-varying covariate misclassified")
for (est in c("sa", "did2s", "bjs")) {
  fit <- run_estimator(est, cov_panel, schema, cov_params, paste0("cov_", est))
  ct <- fit$std$metadata$covariate_treatment
  assert(is.finite(fit$std$overall$att) && identical(unlist(ct$time_invariant_x_time), "lpop") &&
         identical(unlist(ct$time_varying), "tv"), paste(est, "covariate handling wrong"))
  assert(length(fit$std$event_study) > 0 &&
         all(vapply(fit$std$event_study, function(r) r$event_time, 0L) < 100L),
         paste(est, "covariate terms leaked into the event study"))
}
bjs_cov_direct <- as.data.frame(didimputation::did_imputation(
  data = data.table::as.data.table(cov_panel), yname = "lemp", gname = "first.treat",
  tname = "year", idname = "countyreal",
  first_stage = ~ tv + i(year, lpop, ref = 2003) | countyreal + year))
same(run_estimator("bjs", cov_panel, schema, cov_params, "cov_bjs2")$std$overall$att,
     bjs_cov_direct$estimate[1], "BJS covariates differ from direct package call")
cs_cov <- run_estimator("cs", panel, schema, list(outcome_var = "lemp", xformla_vars = list("lpop")),
                        "cov_cs")
same(cs_cov$std$metadata$covariate_treatment$method, "doubly_robust_xformla", "CS covariate note")

# PSD tolerance scales with the matrix.
assert(check_vcov_psd(diag(c(1e6, 1e6, -1e-3)))$psd, "relative tolerance too strict at large scale")
assert(!check_vcov_psd(diag(c(1e-12, -1e-9)))$psd, "tiny-scale indefinite matrix passed")
assert(check_vcov_psd(diag(c(1, 1, 0)))$psd, "singular PSD matrix rejected")
cat("PASS: covariates, character IDs, staggered contracts, relative PSD tolerance\n")

# did_report quotes the envelope stored with each estimate instead of recomputing it:
# a recomputed CS bootstrap SE differs without the seed, and the BJS overall is its
# static ATT, not an average of event-time effects.
source(file.path(mcp_dir, "r", "step6_report.R"))
report_cs <- run_estimator("cs", panel, schema, list(outcome_var = "lemp", seed = 11), "report_cs")
cs_block <- render_estimate(get_object("report_cs"), "report_cs", NULL)
assert(grepl(sprintf("SE %s,", fmt_num(report_cs$std$overall$se)), cs_block, fixed = TRUE),
       "report quotes a CS SE that differs from the estimate tool's")
report_bjs <- run_estimator("bjs", panel, schema, list(outcome_var = "lemp"), "report_bjs")
same(extract_overall_att(get_object("report_bjs")), report_bjs$std$overall$att,
     "agreement table does not use the BJS static ATT")
assert(identical(trend_term(-1), "(t + 1)") && identical(trend_term(0), "t") &&
       identical(trend_term(2), "(t - 2)"), "trend term formatting")
report_did2s <- run_estimator("did2s", panel, schema, list(outcome_var = "lemp"), "report_did2s")
report_sa <- run_estimator("sa", panel, schema, list(outcome_var = "lemp"), "report_sa")
report_stag <- run_estimator("staggered", panel, schema, list(outcome_var = "lemp"), "report_stag")
labels <- vapply(c(cs = "report_cs", sa = "report_sa", bjs = "report_bjs",
                   did2s = "report_did2s", staggered = "report_stag"),
                 function(h) estimator_name_of(get_object(h)), character(1))
assert(identical(unname(labels), names(labels)),
       sprintf("agreement table labels: %s", paste(labels, collapse = ", ")))
# did2s and staggered pre-period coefficients are not placebo estimates; only
# their estimates say so.
caveated <- vapply(list(report_cs, report_sa, report_bjs, report_did2s, report_stag),
                   function(r) any(grepl("not comparable placebo",
                                         unlist(r$std$metadata$warnings), fixed = TRUE)),
                   logical(1))
assert(identical(caveated, c(FALSE, FALSE, FALSE, TRUE, TRUE)),
       "only did2s and staggered carry the pre-period caveat")
# Handles stored before the envelope attribute existed fall back to the class.
bare_bjs <- get_object("report_bjs")
attr(bare_bjs, "did_envelope") <- NULL
assert(identical(estimator_name_of(bare_bjs), "bjs"), "class fallback label for BJS")
cat("PASS: report quotes stored estimate envelopes\n")

# ## Review fixes: reference period, always-treated, SA controls, CS clusters, pre-period caveats
# CS clustered covariance follows the installed did. did >= 2.5.0 sums the
# influence function within clusters (V = crossprod(sums) / n^2), with or
# without the bootstrap; earlier versions average it within clusters
# (crossprod(means) / G^2) and cluster only with the bootstrap.
did_sums <- utils::packageVersion("did") >= "2.5.0"
assert(identical(did_cluster_rule(), if (did_sums) "sums" else "means"), "did cluster rule")
# Unequal clusters (sizes 2 and 3) separate the two rules.
toy_if <- matrix(1:5, ncol = 1)
toy_cl <- c("a", "a", "b", "b", "b")
same(drop(cs_if_covariance(toy_if, toy_cl, rule = "sums")$V), (3^2 + 12^2) / 5^2, "cluster-sum covariance")
same(drop(cs_if_covariance(toy_if, toy_cl, rule = "means")$V), (1.5^2 + 4^2) / 2^2, "cluster-mean covariance")
same(drop(cs_if_covariance(toy_if)$V), sum((1:5)^2) / 5^2, "unit-level covariance")
assert_error(cs_if_covariance(toy_if, toy_cl, rule = "median"), "rule")
set.seed(5)
cl_ids <- unique(panel$countyreal)
# Unequal clusters (36 clusters of 1 to 42 units) separate the two rules.
cl_map <- setNames(sample(1:40, length(cl_ids), TRUE, prob = (1:40)^2), sample(cl_ids))
panel_cl <- transform(panel, cl = unname(cl_map[as.character(countyreal)]))
panel_cl <- panel_cl[sample(nrow(panel_cl)), ]
cs_cl <- est_cs(panel_cl, modifyList(schema, list()), list(outcome_var = "lemp", cluster_var = "cl",
                  bstrap = TRUE, cband = FALSE, biters = 20000, seed = 3), "cs_cl")
es_cl <- extract_event_study(get_object("cs_cl"))
se_rep <- vapply(cs_cl$std$event_study, function(r) r$se, 0)
e_rep <- vapply(cs_cl$std$event_study, function(r) r$event_time, 0)
se_ext <- sqrt(diag(es_cl$sigma))
assert(identical(es_cl$vcov_source, "influence_function_clustered"), "clustered source")
# Bootstrap SEs are noisy: over seeds 1-10 the right rule's median deviation
# was at most 0.08 (max 0.24), the other rule's at least 0.27 (max 0.58).
dev_cl <- abs(se_ext / se_rep[match(es_cl$tVec, e_rep)] - 1)
assert(median(dev_cl) < 0.15 && max(dev_cl) < 0.4,
       "clustered extracted SEs do not match the reported (bootstrap) SEs")
assert(isTRUE(cs_cl$std$metadata$clustering_applied), "clustering_applied with the bootstrap")
notes_cl <- unlist(cs_cl$std$metadata$reliability_notes)
assert(identical(any(grepl("averages the influence function within clusters", notes_cl)), !did_sums),
       "cluster-mean note must appear exactly when did < 2.5.0")
# Bootstrap off: did >= 2.5.0 still clusters (analytical cluster-robust SEs);
# earlier versions ignore the cluster variable. Either way the extracted SEs
# must equal did's reported analytical SEs.
cs_nb <- est_cs(panel_cl, schema, list(outcome_var = "lemp", cluster_var = "cl", bstrap = FALSE,
                                       cband = FALSE), "cs_nb")
es_nb <- extract_event_study(get_object("cs_nb"))
nb_source <- if (did_sums) "influence_function_clustered" else "influence_function_unit_level"
assert(identical(es_nb$vcov_source, nb_source), "bootstrap-off extraction vcov_source")
assert(identical(cs_nb$std$metadata$vcov_source, nb_source), "bootstrap-off estimate vcov_source")
assert(identical(isTRUE(cs_nb$std$metadata$clustering_applied), did_sums),
       "bootstrap-off clustering_applied")
notes_nb <- unlist(cs_nb$std$metadata$reliability_notes)
assert(identical(any(grepl("requested but ignored", notes_nb)), !did_sums),
       "ignored-cluster note must appear exactly when did drops the cluster variable")
same(sqrt(diag(es_nb$sigma)),
     vapply(cs_nb$std$event_study, function(r) r$se, 0)[match(es_nb$tVec, vapply(cs_nb$std$event_study, function(r) r$event_time, 0))],
     "bootstrap-off extracted SEs differ from reported SEs")
# No cluster variable: unit level, and no clustering note with or without the bootstrap.
cs_unit <- est_cs(panel, schema, list(outcome_var = "lemp", bstrap = FALSE, cband = FALSE), "cs_unit")
assert(identical(cs_unit$std$metadata$vcov_source, "influence_function"), "unit-level vcov_source")
assert(isTRUE(cs_unit$std$metadata$clustering_applied), "unit-level clustering_applied")
assert(!any(grepl("cluster", unlist(cs_unit$std$metadata$reliability_notes))),
       "clustering note without a cluster variable")
# A cluster variable one-to-one with the units is unit-level clustering: no note,
# with or without the bootstrap.
panel_u <- transform(panel, cl_unit = countyreal + 0)
for (boot in c(FALSE, TRUE)) {
  cs_u <- est_cs(panel_u, schema, list(outcome_var = "lemp", cluster_var = "cl_unit", bstrap = boot,
                                       cband = FALSE, biters = 200, seed = 1), "cs_u")
  assert(identical(cs_u$std$metadata$vcov_source, "influence_function") &&
           isTRUE(cs_u$std$metadata$clustering_applied) &&
           !any(grepl("cluster", unlist(cs_u$std$metadata$reliability_notes))),
         sprintf("unit-equivalent cluster variable treated as coarser (bstrap = %s)", boot))
}
cat("PASS: CS clustered covariance follows the installed did\n")

# Reference period, estimator and base period travel with the event-study handle.
cs_ant <- est_cs(panel, schema, list(outcome_var = "lemp", anticipation = 1, bstrap = FALSE,
                                     cband = FALSE), "cs_ant")
es_ant <- extract_event_study(get_object("cs_ant"))
assert(identical(es_ant$reference_period, -2L) && identical(es_ant$estimator, "cs") &&
       identical(es_ant$base_period, "universal"), "CS anticipation=1 reference/estimator/base")
# With anticipation = 1 the 2004 cohort (first period 2003) has no untreated,
# unanticipated period, so did drops it; the note must give that reason.
notes_ant <- unlist(cs_ant$std$metadata$reliability_notes)
assert(any(grepl("2004", notes_ant) & grepl("anticipation window", notes_ant)),
       "anticipation-window cohort note missing")
assert(!any(grepl("single-unit", notes_ant)), "anticipation-window cohort blamed on cohort size")
# A cohort first treated after the last period (2007, with the panel cut at
# 2006) serves as never treated; the note must say so.
cs_late <- est_cs(panel[panel$year <= 2006, ], schema, list(outcome_var = "lemp", bstrap = FALSE,
                                                            cband = FALSE), "cs_late")
notes_late <- unlist(cs_late$std$metadata$reliability_notes)
assert(any(grepl("2007", notes_late) & grepl("as never treated", notes_late)),
       "late cohort note missing")
assert(!any(grepl("single-unit", notes_late)), "late cohort blamed on cohort size")
assert(identical(extract_event_study(cs$r_object)$reference_period, -1L), "CS default reference")
cs_v <- est_cs(panel, schema, list(outcome_var = "lemp", base_period = "varying", bstrap = FALSE,
                                   cband = FALSE), "cs_v")
assert(identical(extract_event_study(get_object("cs_v"))$base_period, "varying"), "varying base_period")
sa_h <- run_estimator("sa", panel, schema, list(outcome_var = "lemp"), "sa_h")
es_sa <- extract_event_study(get_object("sa_h"))
assert(identical(es_sa$estimator, "sa") && identical(es_sa$reference_period, -1L), "SA handle fields")
d2_h <- run_estimator("did2s", panel_d2, schema, list(outcome_var = "lemp"), "d2_h")
w <- character()
es_d2 <- withCallingHandlers(extract_event_study(get_object("d2_h")),
  warning = function(x) { w <<- c(w, conditionMessage(x)); invokeRestart("muffleWarning") })
assert(identical(es_d2$estimator, "did2s") && any(grepl("pre-period", w)),
       "did2s extraction must warn that pre-period coefficients are not placebo estimates")
assert(any(grepl("pre-period", unlist(d2_h$std$metadata$warnings))), "did2s metadata warning")
st_h <- run_estimator("staggered", panel, schema, list(outcome_var = "lemp"), "st_h")
w <- character()
es_st <- withCallingHandlers(extract_event_study(get_object("st_h")),
  warning = function(x) { w <<- c(w, conditionMessage(x)); invokeRestart("muffleWarning") })
assert(identical(es_st$estimator, "staggered") && any(grepl("pre-period", w)), "staggered extraction warning")
assert(any(grepl("pre-period", unlist(st_h$std$metadata$warnings))), "staggered metadata warning")
res_h <- dispatch_extract_event_study(1, list(estimate_id = "cs_ant", handle_id = "es_ant_h"))$result
assert(identical(res_h$reference_period, -2L) && identical(res_h$estimator, "cs") &&
       identical(res_h$base_period, "universal"), "dispatch result lacks reference_period/estimator/base_period")
cat("PASS: event-study handle carries reference period, estimator and base period\n")

# Always-treated units are dropped once, for every estimator.
panel_at <- panel
at_ids <- unique(panel_at$countyreal)[1:20]
panel_at$first.treat[panel_at$countyreal %in% at_ids] <- 2003
panel_keep <- panel_at[!panel_at$countyreal %in% at_ids, ]
for (est in c("cs", "sa", "bjs", "did2s", "staggered")) {
  p_at <- run_estimator(est, panel_at, schema, list(outcome_var = "lemp"), paste0("at_", est))
  p_ok <- run_estimator(est, panel_keep, schema, list(outcome_var = "lemp"), paste0("ok_", est))
  assert(identical(p_at$std$metadata$n_always_treated_dropped, 20L), paste(est, "n_always_treated_dropped"))
  assert(any(grepl("always-treated", unlist(p_at$std$metadata$warnings))), paste(est, "always-treated warning"))
  same(p_at$std$overall$att, p_ok$std$overall$att, paste(est, "ATT changes when always-treated are dropped manually"))
  assert(length(p_at$std$event_study) > 0, paste(est, "event study empty"))
}
base_cs <- run_estimator("cs", panel, schema, list(outcome_var = "lemp"), "base_cs")
assert(identical(base_cs$std$metadata$n_always_treated_dropped, 0L), "default panel must drop nothing")
cat("PASS: always-treated units dropped in run_estimator\n")

# Sun-Abraham without never-treated units uses the last-treated cohort as control.
panel_nn <- panel[panel$first.treat > 0 & panel$first.treat < 2007, ]
sa_nn <- run_estimator("sa", panel_nn, schema, list(outcome_var = "lemp"), "sa_nn")
sub <- panel_nn[panel_nn$year < 2006, ]
sub$g <- ifelse(sub$first.treat == 2006, Inf, sub$first.treat)
fit_nn <- fixest::feols(lemp ~ sunab(g, year) | countyreal + year, sub, cluster = ~countyreal)
same(sa_nn$std$overall$att, as.numeric(summary(fit_nn, agg = "att")$coeftable["ATT", 1]),
     "SA without never-treated differs from last-cohort-as-control")
md_nn <- sa_nn$std$metadata
assert(identical(md_nn$control_group, "last_treated_cohort") && identical(md_nn$control_cutoff_period, 2006),
       "SA control_group / control_cutoff_period")
assert(any(grepl("last-treated cohort", unlist(md_nn$warnings))), "SA last-cohort warning")
assert_error(run_estimator("sa", panel[panel$first.treat == 2004, ], schema, list(outcome_var = "lemp"), "x"),
             "at least two")
# Collinearity is surfaced.
assert(length(collinearity_warning(list(collin.var = c("a", "b")), "SA")) == 1L &&
       length(collinearity_warning(list(collin.var = character()), "SA")) == 0L,
       "collinearity_warning")
cat("PASS: SA uses last-treated cohort when no never-treated units exist\n")

# CS without never-treated units: did keeps the last-treated cohort (2006 here)
# as the comparison group under either control_group and drops the periods from
# its treatment on; with "nevertreated" that cohort is the only comparison group.
for (cg in c("nevertreated", "notyettreated")) {
  cs_nn <- suppressWarnings(run_estimator("cs", panel_nn, schema, list(
    outcome_var = "lemp", control_group = cg, bstrap = FALSE, cband = FALSE), paste0("cs_nn_", cg)))
  md_cs_nn <- cs_nn$std$metadata
  want <- if (cg == "nevertreated") "last_treated_cohort" else "notyettreated"
  assert(identical(md_cs_nn$control_group, want) && identical(md_cs_nn$control_cutoff_period, 2006),
         sprintf("CS %s without never-treated: control_group / control_cutoff_period", cg))
  notes_nn <- unlist(md_cs_nn$reliability_notes)
  assert(any(grepl("2006, the last treated", notes_nn) & grepl("comparison group", notes_nn)),
         sprintf("CS %s without never-treated: comparison-cohort note missing", cg))
  assert(!any(grepl("single-unit", notes_nn)), "CS comparison cohort blamed on cohort size")
}
assert(is.null(base_cs$std$metadata$control_cutoff_period) &&
         identical(base_cs$std$metadata$control_group, "notyettreated"),
       "CS with never-treated units reports a cutoff period")
cat("PASS: CS names the last-treated cohort as the comparison group without never-treated units\n")

# BJS min_e earlier than the data supports must not error.
bjs_far <- run_estimator("bjs", panel, schema, list(outcome_var = "lemp", min_e = -10), "bjs_far")
bjs_def <- run_estimator("bjs", panel, schema, list(outcome_var = "lemp"), "bjs_def")
assert(min(vapply(bjs_far$std$event_study, function(r) r$event_time, 0)) <= -2 &&
       length(bjs_far$std$event_study) >= length(bjs_def$std$event_study) - 1,
       "BJS min_e = -10 lost its pre-period horizons")
cat("PASS: BJS min_e beyond the data\n")

# ## Clusters and event-time composition
# mpdta assigns treatment by state (first.treat is the state's minimum-wage
# year): 29 states, 13 ever treated (2004: 1, 2006: 3, 2007: 9), 16 never.
panel_st <- panel
panel_st$state <- panel_st$countyreal %/% 1000
sa_st <- run_estimator("sa", panel_st, schema, list(outcome_var = "lemp", cluster_var = "state"), "sa_st")
assert(identical(sa_st$std$metadata$control_group, "nevertreated"),
       "SA with never-treated units names them as its comparison group")
cl <- sa_st$std$metadata$clusters
assert(identical(cl$var, "state") && cl$n_clusters == 29L && cl$n_treated_clusters == 13L &&
       cl$n_never_treated_clusters == 16L && identical(cl$unit_level, FALSE) && isTRUE(cl$applied),
       "state cluster counts")
by_cohort <- vapply(cl$treated_clusters_by_cohort, function(x) x$n_clusters, integer(1))
assert(identical(unname(by_cohort), c(1L, 3L, 9L)), "treated states by cohort")
comp <- sa_st$std$metadata$event_composition
comp_at <- function(e) Filter(function(r) r$event_time == e, comp)[[1]]
assert(comp_at(0)$n_treated_clusters == 13L && comp_at(2)$n_treated_clusters == 1L &&
       identical(unlist(comp_at(3)$cohorts), 2004) && comp_at(3)$n_treated_units == 20L,
       "event-time composition")
assert(!any(vapply(comp, function(r) r$event_time == -1, logical(1))),
       "the reference period has no composition row")
notes_st <- unlist(sa_st$std$metadata$reliability_notes)
assert(any(grepl("fewer than 10 treated clusters of state", notes_st)) &&
       any(grepl("e = 2: 1", notes_st, fixed = TRUE)), "thin event times flagged")
# Unit-level clustering on mpdta: 191 treated counties, no cluster notes.
sa_unit <- run_estimator("sa", panel, schema, list(outcome_var = "lemp"), "sa_unit")
cl_unit <- sa_unit$std$metadata$clusters
assert(isTRUE(cl_unit$unit_level) && cl_unit$n_treated_clusters == 191L &&
       !any(grepl("treated (units|clusters)", unlist(sa_unit$std$metadata$reliability_notes))),
       "unit-level clusters")
# Few treated clusters overall.
few <- panel_st[panel_st$first.treat %in% c(0, 2006), ]
sa_few <- run_estimator("sa", few, schema, list(outcome_var = "lemp", cluster_var = "state"), "sa_few")
assert(any(grepl("Only 3 treated clusters of state", unlist(sa_few$std$metadata$reliability_notes))),
       "few treated clusters overall")
# staggered cannot cluster above the unit.
stag_st <- run_estimator("staggered", panel_st, schema,
                         list(outcome_var = "lemp", cluster_var = "state"), "stag_st")
assert(identical(stag_st$std$metadata$clusters$applied, FALSE) &&
       any(grepl("staggered cannot cluster", unlist(stag_st$std$metadata$reliability_notes))),
       "staggered clustering note")
ref_rows <- Filter(function(r) isTRUE(r$is_reference), stag_st$std$event_study)
e_minus_1 <- Filter(function(r) r$event_time == -1L, stag_st$std$event_study)
assert(length(ref_rows) == 1L && ref_rows[[1]]$event_time == -1L &&
       !any(vapply(stag_st$std$metadata$event_composition, function(r) r$event_time == -1, logical(1))),
       sprintf("staggered's normalized e = -1 row is the reference period (e = -1 row: %s)",
               paste(deparse(e_minus_1), collapse = " ")))
# Rounding can leave a residue in that row: R 4.6 on Linux does, R 4.5 on macOS
# gives exact zeros. A negligible residue is set to exactly zero, so the flag,
# and the extractor's drop of rows without a positive SE, hold on every platform.
es_noise <- data.frame(estimate = c(0.03, 1e-17, -0.05, -0.1), se = c(0.02, 3e-10, 0.015, 0.02),
                       se_neyman = c(0.02, 3e-10, 0.015, 0.02), eventTime = -2:1)
z <- zero_staggered_reference(es_noise)
assert(identical(c(z$estimate[2], z$se[2], z$se_neyman[2]), c(0, 0, 0)) &&
       identical(z[-2, ], es_noise[-2, ]) && staggered_reference_flag(z$eventTime, z$estimate, z$se),
       "a rounding residue in staggered's e = -1 row is set to exactly zero")
clamped <- transform(es_noise, se = replace(se, 2, 0), se_neyman = replace(se_neyman, 2, 0))
assert(identical(zero_staggered_reference(clamped)$estimate[2], 0),
       "an estimate residue next to a clamped SE is set to zero")
real <- transform(es_noise, estimate = replace(estimate, 2, 0.01))
missing <- transform(es_noise, estimate = replace(estimate, 2, NA_real_))
only_ref <- es_noise[2, ]
assert(identical(zero_staggered_reference(real), real) &&
       identical(zero_staggered_reference(missing), missing) &&
       identical(zero_staggered_reference(only_ref), only_ref) && is.null(zero_staggered_reference(NULL)),
       "a real, missing or unscaled e = -1 row is left alone")
cat("PASS: staggered's e = -1 reference row, rounding residue included\n")
es_st <- dispatch_extract_event_study("x", list(estimate_id = "sa_st", handle_id = "es_st"))
assert(identical(es_st$result$clusters$var, "state") &&
       length(get_object("es_st")$event_composition) == length(comp),
       "the event-study handle carries clusters and composition")
same(get_object("es_st")$source_overall$se, sa_st$std$overall$se,
     "the event-study handle carries the estimate's overall SE")
cat("PASS: cluster counts, event-time composition and their notes\n")

# ## Composition follows each estimator's sample
units_at <- function(est, e) {
  row <- Filter(function(r) r$event_time == e, est$std$metadata$event_composition)
  if (length(row) == 0L) NA_integer_ else row[[1]]$n_treated_units
}
# SA without never-treated units: the last-treated cohort (2006) is the control
# and periods from 2006 on are dropped, so only the 2004 cohort counts.
assert(identical(units_at(sa_nn, 0), 20L) && identical(units_at(sa_nn, 1), 20L),
       "SA without never-treated units counts the control cohort as treated")
assert(identical(sa_nn$std$metadata$clusters$n_treated_clusters, 20L),
       "SA without never-treated units: treated clusters exclude the control cohort")
# did and staggered keep only units observed in every period; BJS keeps every
# observation. Five 2004 counties lose their 2003 row.
gone <- head(unique(panel$countyreal[panel$first.treat == 2004]), 5)
unb <- panel[!(panel$countyreal %in% gone & panel$year == 2003), ]
cs_unb <- run_estimator("cs", unb, schema, list(outcome_var = "lemp"), "cs_unb")
assert(identical(units_at(cs_unb, 0), 186L), "CS composition counts only the balanced panel")
assert(any(grepl("did estimated on 495 of the 500 units", unlist(cs_unb$std$metadata$warnings))),
       "CS says how many units did left out")
# A numeric timing column: did 2.3.0 loses never-treated units from an integer one.
direct <- suppressWarnings(suppressMessages(did::aggte(did::att_gt(
  yname = "lemp", tname = "year", idname = "countyreal", gname = "first.treat",
  data = transform(unb, first.treat = as.numeric(first.treat)),
  control_group = "notyettreated", base_period = "universal", bstrap = FALSE), type = "simple")))
same(cs_unb$std$overall$att, direct$overall.att, "CS on the balanced panel differs from did's own balancing")
stag_unb <- run_estimator("staggered", unb, schema, list(outcome_var = "lemp"), "stag_unb")
assert(identical(units_at(stag_unb, 0), 186L), "staggered composition counts only the balanced panel")
assert(any(grepl("staggered estimated on 495 of the 500 units", unlist(stag_unb$std$metadata$warnings))),
       "staggered says how many units it left out")
stag_direct <- suppressWarnings(staggered::staggered(
  df = transform(unb, first.treat = ifelse(first.treat == 0, Inf, first.treat)),
  i = "countyreal", t = "year", g = "first.treat", y = "lemp", estimand = "simple"))
same(stag_unb$std$overall$att, stag_direct$estimate, "staggered on an unbalanced panel differs from the package")
# staggered drops a cohort of one unit; so does its composition.
lone <- panel
lone$first.treat[lone$countyreal == unique(lone$countyreal[lone$first.treat == 0])[1]] <- 2005
stag_lone <- run_estimator("staggered", lone, schema, list(outcome_var = "lemp"), "stag_lone")
assert(identical(units_at(stag_lone, 0), 191L), "staggered composition leaves out a single-unit cohort")
bjs_unb <- run_estimator("bjs", unb, schema, list(outcome_var = "lemp"), "bjs_unb")
assert(identical(units_at(bjs_unb, 0), 191L), "BJS composition keeps every observed unit")
assert(isFALSE(staggered_reference_flag(c(-2L, -1L, 0L), c(0.1, NA, 0.2), c(0.01, NA, 0.02))),
       "an NA e = -1 row of staggered is not the normalized reference")
assert(isTRUE(staggered_reference_flag(c(-2L, -1L, 0L), c(0.1, 0, 0.2), c(0.01, 0, 0.02))),
       "a zero e = -1 row of staggered is the normalized reference")
# Without never-treated units did uses the last cohort (2007) as the control and drops 2007,
# so five 2004 counties missing only 2007 stay in, and only cohorts 2004 and 2006 are treated.
nn_gone <- head(unique(panel$countyreal[panel$first.treat == 2004]), 5)
nn_unb <- panel[panel$first.treat > 0 & !(panel$countyreal %in% nn_gone & panel$year == 2007), ]
cs_nn <- run_estimator("cs", nn_unb, schema, list(outcome_var = "lemp"), "cs_nn")
direct_nn <- suppressWarnings(suppressMessages(did::aggte(did::att_gt(
  yname = "lemp", tname = "year", idname = "countyreal", gname = "first.treat",
  data = transform(nn_unb, first.treat = as.numeric(first.treat)),
  control_group = "notyettreated", base_period = "universal", bstrap = FALSE), type = "simple")))
same(cs_nn$std$overall$att, direct_nn$overall.att, "CS without never-treated units differs from did")
assert(identical(units_at(cs_nn, 0), 60L) && identical(units_at(cs_nn, 1), 20L) &&
       identical(units_at(cs_nn, -3), 40L),
       "CS composition: the control cohort is not treated, and dropped periods do not count")
assert(identical(cs_nn$std$metadata$clusters$n_treated_clusters, 60L), "CS treated clusters exclude the control cohort")
assert(!any(grepl("did estimated on", unlist(cs_nn$std$metadata$warnings))), "did kept every unit here")
# With anticipation = 1 did cannot use the 2004 cohort (treated in its first period).
cs_ant1 <- run_estimator("cs", panel, schema, list(outcome_var = "lemp", anticipation = 1L,
                                                    bstrap = FALSE, cband = FALSE), "cs_ant1")
assert(identical(units_at(cs_ant1, 0), 171L), "CS composition leaves out a cohort did cannot use")
assert(identical(unlist(cs_ant1$std$metadata$observed_post_event_times), c(0, 1)),
       "observed post event times come from did's sample")
assert(identical(unlist(base_cs$std$metadata$observed_post_event_times), c(0, 1, 2, 3)),
       "the estimate records the post event times its sample observes")
cat("PASS: composition follows each estimator's sample\n")

# ## DRDID: matches the package and seeds its bootstrap
two <- panel[panel$year %in% c(2003, 2004) & panel$first.treat %in% c(0, 2004), ]
dr_plain <- run_drdid(two, schema, list(outcome_var = "lemp", time_values = list(2003, 2004)), "dr_plain")
direct_dr <- DRDID::drdid(yname = "lemp", tname = "year", idname = "countyreal", dname = "treat",
                          xformla = NULL, data = two, panel = TRUE, estMethod = "imp")
same(dr_plain$std$overall$att, direct_dr$ATT, "DRDID ATT differs from DRDID::drdid")
same(dr_plain$std$overall$se, direct_dr$se, "DRDID SE differs from DRDID::drdid")
assert(is.null(dr_plain$std$metadata$seed_used), "no seed is reported without the bootstrap")
boot_params <- list(outcome_var = "lemp", time_values = list(2003, 2004), boot = TRUE, nboot = 199L)
dr_a <- run_drdid(two, schema, boot_params, "dr_a")
dr_b <- run_drdid(two, schema, boot_params, "dr_b")
assert(identical(dr_a$std$overall$se, dr_b$std$overall$se), "a bootstrapped DRDID repeats exactly")
assert(identical(dr_a$std$metadata$seed_used, DID_DEFAULT_SEED), "the default seed is reported")
dr_c <- run_drdid(two, schema, modifyList(boot_params, list(seed = 7L)), "dr_c")
assert(identical(dr_c$std$metadata$seed_used, 7L) && !identical(dr_c$std$overall$se, dr_a$std$overall$se),
       "the seed sets the bootstrap draws")
cat("PASS: DRDID matches the package and seeds its bootstrap\n")

# ## A trimmed event study keeps the post event times the sample observes
trimmed <- dispatch_extract_event_study(1L, list(estimate_id = "base_cs", handle_id = "es_trim", max_e = 2))
es_trim <- get_object("es_trim")
assert(max(es_trim$tVec) == 2 && identical(unlist(es_trim$observed_post_event_times), c(0, 1, 2, 3)),
       "the trimmed handle still knows e = 3 exists")
cat("PASS: a trimmed event study keeps the observed post event times\n")

# Assignment level: columns constant within unit, coarser than the unit, that
# nest treatment timing and are not a recoding of it.
lv <- assignment_levels(panel_st, "countyreal", "year", "first.treat")
assert(length(lv) == 1L && identical(lv[[1]]$var, "state") && lv[[1]]$n_groups == 29L &&
       lv[[1]]$n_treated_groups == 13L, "state detected as the assignment level")
assert(length(assignment_levels(panel, "countyreal", "year", "first.treat")) == 0L,
       "no grouping column, no candidate (treat and lpop are not candidates)")
mixed_region <- panel_st
mixed_region$region <- mixed_region$state %% 3
assert(!("region" %in% vapply(assignment_levels(mixed_region, "countyreal", "year", "first.treat"),
                              function(x) x$var, character(1))),
       "a grouping that does not nest timing is not a candidate")
coarse <- panel_st
coarse$division <- coarse$state %/% 10
assert(!all(tapply(coarse$first.treat, coarse$division, function(x) length(unique(x)) == 1)),
       "test data: some division mixes treatment timings")
coarse$half <- paste(coarse$first.treat, coarse$state %% 2)  # one timing per group
assert(length(unique(coarse$half)) > 4L, "test data: more groups than timings")
found <- vapply(assignment_levels(coarse, "countyreal", "year", "first.treat"),
                function(x) x$var, character(1))
assert(!"division" %in% found, "a grouping that mixes timings is not a candidate")
assert(identical(found, c("state", "half")), "every grouping that nests timing is a candidate, finest first")
cat("PASS: assignment-level detection\n")
