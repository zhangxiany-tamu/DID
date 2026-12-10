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

# ## Setup
# Rscript encodes spaces in the script path as "~+~" ("My Drive" ->
# "My~+~Drive"); decode before resolving so absolute-path runs work.
script_arg <- grep("^--file=", commandArgs(FALSE), value = TRUE)
script_path <- gsub("~+~", " ", sub("^--file=", "", script_arg[[1]]), fixed = TRUE)
mcp_dir <- dirname(dirname(normalizePath(script_path, mustWork = TRUE)))
for (file in c("object_store.R", "step1_load_panel.R", "step1_recode.R", "step1_profile.R",
               "step1_checks.R", "step3_common.R", "step3_estimators.R",
               "step3_extractors.R", "step3_dispatch.R")) {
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

# BJS min_e earlier than the data supports must not error.
bjs_far <- run_estimator("bjs", panel, schema, list(outcome_var = "lemp", min_e = -10), "bjs_far")
bjs_def <- run_estimator("bjs", panel, schema, list(outcome_var = "lemp"), "bjs_def")
assert(min(vapply(bjs_far$std$event_study, function(r) r$event_time, 0)) <= -2 &&
       length(bjs_far$std$event_study) >= length(bjs_def$std$event_study) - 1,
       "BJS min_e = -10 lost its pre-period horizons")
cat("PASS: BJS min_e beyond the data\n")
