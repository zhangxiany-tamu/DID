#!/usr/bin/env Rscript
# Contracts for Steps 1, 2, 4, 5 and the report. Inputs are built directly
# (SA via fixest::sunab + HonestDiD:::sunab_beta_vcv, simulated panels), not by
# the Step 3 estimators.
# Run: cd mcp/scripts && Rscript test-inference-contracts.R
#
# ## Contents
# - [Setup](#setup)
# - [HonestDiD target](#honestdid-target)
# - [Overall-ATT target](#overall-att-target)
# - [Breakdown](#breakdown)
# - [Smoothness grid](#smoothness-grid)
# - [TWFE diagnostics](#twfe-diagnostics)
# - [Step 1 checks](#step-1-checks)
# - [Report formatting](#report-formatting)
# - [Reference period handling](#reference-period-handling)
# - [Power analysis](#power-analysis)
# - [Setup check](#setup-check)

# ## Setup
script_arg <- grep("^--file=", commandArgs(FALSE), value = TRUE)
mcp_dir <- dirname(dirname(normalizePath(
  gsub("~+~", " ", sub("^--file=", "", script_arg[[1]]), fixed = TRUE))))
for (file in c("object_store.R", "step1_recode.R", "step1_profile.R",
               "step1_checks.R", "step2_twfe.R", "step4_power.R",
               "step5_sensitivity.R", "step6_report.R", "replay_runner.R")) {
  source(file.path(mcp_dir, "r", file))
}
`%||%` <- function(x, y) if (is.null(x)) y else x
assert <- function(ok, message) if (!isTRUE(ok)) stop(message, call. = FALSE)
near <- function(a, b, tol, message) {
  assert(isTRUE(all(abs(a - b) <= tol)),
         sprintf("%s (got %s, expected %s)", message,
                 paste(format(a, digits = 4), collapse = ","),
                 paste(format(b, digits = 4), collapse = ",")))
}
quiet <- function(expr) suppressWarnings(suppressMessages(expr))
passed <- 0L
check <- function(name, expr) {
  force(expr)
  passed <<- passed + 1L
  cat(sprintf("ok - %s\n", name))
}

# Event study from SA on mpdta, reference period -1 omitted.
sa_event_study <- function() {
  suppressMessages({ library(did); library(fixest) })
  data(mpdta, package = "did")
  m <- mpdta
  m$g <- ifelse(m$first.treat == 0, 10000, m$first.treat)
  fit <- feols(lemp ~ sunab(g, year) | countyreal + year, m, cluster = ~countyreal)
  bv <- HonestDiD:::sunab_beta_vcv(fit)
  list(betahat = as.numeric(bv$beta), sigma = unname(bv$sigma), tVec = bv$cohorts)
}
# Small design: pre estimates ~0, post effect 0.1 with se 0.01 (effect/se kept small: HonestDiD ARP grids fail for huge t-stats).
toy_es <- function(post = c(0.1, 0.1), pre = c(0.001, -0.001), se = 0.01) {
  k <- length(pre) + length(post)
  list(betahat = c(pre, post), sigma = diag(se^2, k),
       tVec = c(seq(-length(pre) - 1, -2), seq(0, length(post) - 1)))
}

# ## HonestDiD target
es <- sa_event_study()
fast <- list(Mbarvec = 0, refine_breakdown = FALSE)

check("default target is the post-period average with label and l_vec", {
  out <- quiet(run_honest_sensitivity(es, fast))
  assert(identical(out$target, "post_average"), "default target must be post_average")
  near(out$l_vec, rep(1 / 4, 4), 1e-12, "l_vec must be equal weights over 4 post periods")
  assert(grepl("average of post-period effects e=0..3", out$target_label, fixed = TRUE),
         paste("unexpected label:", out$target_label))
  near(c(out$original$lb, out$original$ub), c(-0.117, -0.038), 0.002,
       "SA post-average original CI")
  assert(out$significant_original, "post-average original CI excludes 0")
})
check("first_post target reproduces the HonestDiD default CI that covers 0", {
  out <- quiet(run_honest_sensitivity(es, c(fast, list(target = "first_post"))))
  near(c(out$original$lb, out$original$ub), c(-0.043, 0.003), 0.002,
       "SA first-post original CI")
  assert(!out$significant_original, "first-post CI covers 0")
  assert(out$breakdown_M == 0 && !out$breakdown_censored,
         "non-significant original => breakdown 0, not censored")
})
check("l_vec overrides target and is validated", {
  out <- quiet(run_honest_sensitivity(es, c(fast, list(target = "first_post",
                                                        l_vec = c(0, 0, 0, 1)))))
  assert(identical(out$target, "custom"), "custom l_vec => target custom")
  near(out$l_vec, c(0, 0, 0, 1), 1e-12, "l_vec preserved")
  err <- tryCatch(quiet(run_honest_sensitivity(es, c(fast, list(l_vec = c(1, 0))))),
                  error = conditionMessage)
  assert(is.character(err) && grepl("length 2 but there are 4", err), "bad l_vec length not rejected")
  err <- tryCatch(quiet(run_honest_sensitivity(es, c(fast, list(target = "last")))),
                  error = conditionMessage)
  assert(is.character(err) && grepl("target must be one of", err), "bad target not rejected")
})

# ## Overall-ATT target
# mpdta's event-time composition: treated counties and treated states observed
# at each event time (the 2004 cohort is one state of 20 counties).
mpdta_composition <- function() {
  times <- c(-4, -3, -2, 0, 1, 2, 3)
  units <- c(131L, 171L, 171L, 191L, 60L, 20L, 20L)
  clusters <- c(9L, 12L, 12L, 13L, 4L, 1L, 1L)
  lapply(seq_along(times), function(i) list(event_time = times[i], n_treated_units = units[i],
                                            n_treated_clusters = clusters[i]))
}
check("overall_att weights post event times by their treated units", {
  ps <- split_event_study_periods(list(betahat = rep(0, 7), sigma = diag(7),
                                       tVec = c(-4, -3, -2, 0, 1, 2, 3)), -1)
  t <- resolve_target_l_vec(ps, "overall_att", composition = mpdta_composition())
  near(t$l_vec, c(191, 60, 20, 20) / 291, 1e-12, "weights proportional to treated units")
  assert(identical(t$target, "overall_att"), "target name")
  assert(grepl("overall ATT", t$target_label, fixed = TRUE) &&
         grepl("191, 60, 20, 20", t$target_label, fixed = TRUE), paste("label:", t$target_label))
  assert(identical(resolve_target_l_vec(ps, NULL, composition = mpdta_composition())$target,
                   "overall_att"), "the default follows the overall ATT when the composition is known")
  assert(identical(resolve_target_l_vec(ps, NULL)$target, "post_average"),
         "and the post-period average otherwise")
  err <- tryCatch(resolve_target_l_vec(ps, "overall_att"), error = conditionMessage)
  assert(is.character(err) && grepl("composition", err), "overall_att without a composition must fail")
})
check("overall_att gives anticipation periods weight 0", {
  ps <- split_event_study_periods(list(betahat = rep(0, 5), sigma = diag(5),
                                       tVec = c(-4, -3, -1, 0, 1)), -2)
  comp <- list(list(event_time = -1, n_treated_units = 191L),
               list(event_time = 0, n_treated_units = 191L),
               list(event_time = 1, n_treated_units = 60L))
  near(resolve_target_l_vec(ps, "overall_att", composition = comp)$l_vec, c(0, 191, 60) / 251,
       1e-12, "anticipation weight 0")
})
check("HonestDiD on the overall_att target is centred on the weighted event-study estimate", {
  es_c <- es
  es_c$event_composition <- mpdta_composition()
  out <- quiet(run_honest_sensitivity(es_c, fast))
  assert(identical(out$target, "overall_att"), "default target with a composition")
  near(out$target_estimate, sum(c(191, 60, 20, 20) / 291 * es$betahat[4:7]), 1e-12, "target estimate")
  near((out$original$lb + out$original$ub) / 2, out$target_estimate, 1e-9,
       "original CI centred on the target")
})

check("HonestDiD notes when the overall ATT's own SE exceeds the fixed-weight SE", {
  es_c <- es
  es_c$event_composition <- mpdta_composition()
  es_c$source_overall <- list(att = -0.04, se = 1)
  out <- quiet(run_honest_sensitivity(es_c, fast))
  assert(is.numeric(out$target_se) && length(out$target_se) == 1L, "target_se reported")
  near(out$target_se, sqrt(drop(t(out$l_vec) %*% es$sigma[4:7, 4:7] %*% out$l_vec)), 1e-12,
       "target_se = sqrt(l' Sigma l)")
  gap <- "treats the event-time weights as fixed"
  assert(any(grepl(gap, unlist(out$notes), fixed = TRUE)), paste("note:", unlist(out$notes)))
  es_c$source_overall$se <- out$target_se
  assert(!any(grepl(gap, unlist(quiet(run_honest_sensitivity(es_c, fast))$notes), fixed = TRUE)),
         "no note when the two SEs agree")
  es_c$source_overall$se <- 1
  first <- quiet(run_honest_sensitivity(es_c, c(fast, list(target = "first_post"))))
  assert(!any(grepl(gap, unlist(first$notes), fixed = TRUE)), "the note is for the overall ATT only")
})

# ## Breakdown
check("find_breakdown_M returns the LAST excluding grid value", {
  grid <- data.frame(Mbar = c(0, 0.5, 1, 1.5, 2),
                     lb = c(0.4, 0.2, 0.05, -0.1, -0.3),
                     ub = c(1.0, 1.1, 1.3, 1.5, 1.8))
  bd <- find_breakdown_M(grid, "Mbar", TRUE)
  assert(bd$breakdown_M == 1 && !bd$breakdown_censored, "last excluding is Mbar = 1")
  assert(bd$first_covering_M == 1.5, "first covering is 1.5")
})
check("refine_breakdown bisects to the analytic breakdown", {
  # CI = [1 - m, 3 + m] excludes 0 iff m < 1 (analytic breakdown = 1).
  ci <- function(m) c(1 - m, 3 + m)
  r <- refine_breakdown(ci, lo = 0.5, hi = 1.5, steps = 6)
  assert(r$breakdown_M < 1 && r$breakdown_M > 1 - 1 / 2^6 - 1e-12,
         sprintf("refined breakdown %s not within 1/64 of 1", r$breakdown_M))
  assert(nrow(r$points) == 6, "one CI evaluation per bisection step")
})
check("original CI covering 0 gives breakdown 0 (not NA)", {
  grid <- data.frame(Mbar = c(0, 1), lb = c(-0.1, -0.3), ub = c(0.2, 0.4))
  bd <- find_breakdown_M(grid, "Mbar", significant_original = FALSE)
  assert(bd$breakdown_M == 0 && !bd$breakdown_censored, "breakdown 0 expected")
  out <- quiet(run_honest_sensitivity(toy_es(post = c(0.001, 0.001)), list(Mbarvec = c(0, 1))))
  assert(!out$significant_original && out$breakdown_M == 0, "end-to-end breakdown 0")
})
check("censored: every tested value excludes 0 => largest tested, flagged", {
  grid <- data.frame(Mbar = c(0, 1, 2), lb = c(0.4, 0.3, 0.2), ub = c(1, 1, 1))
  bd <- find_breakdown_M(grid, "Mbar", TRUE)
  assert(bd$breakdown_M == 2 && bd$breakdown_censored, "censored at max tested")
  out <- quiet(run_honest_sensitivity(toy_es(), list(Mbarvec = c(0, 1, 2))))
  assert(out$breakdown_censored && out$breakdown_M == 2 && out$significant_original,
         "end-to-end censored case")
  assert(is.null(out$breakdown_refinement), "no bisection when censored")
})
check("end-to-end breakdown is a tested value, finite, and refined", {
  # Larger pre-trends so the RM CI covers 0 somewhere on the grid.
  es2 <- toy_es(post = c(0.3, 0.3), pre = c(0.1, -0.1, 0.05), se = 0.05)
  out <- quiet(run_honest_sensitivity(es2, list(Mbarvec = c(0, 0.5, 1, 2, 4))))
  assert(is.finite(out$breakdown_M), "breakdown must be finite")
  if (!out$breakdown_censored) {
    last <- tail(out$robust[ci_excludes_zero(out$robust$lb, out$robust$ub), "Mbar"], 1)
    assert(out$breakdown_M >= last, "refined breakdown >= last excluding grid value")
    first_cover <- min(out$robust$Mbar[!ci_excludes_zero(out$robust$lb, out$robust$ub)])
    assert(out$breakdown_M < first_cover, "refined breakdown below first covering value")
  }
})

# ## Smoothness grid
check("smoothness with Mvec = NULL uses HonestDiD's data-driven grid", {
  out <- quiet(run_honest_sensitivity(toy_es(), list(method = "smoothness")))
  assert(nrow(out$robust) > 4, "data-driven grid should have more than the old 4 points")
  assert(out$m_col == "M" && out$robust$M[1] == 0, "grid starts at M = 0")
  assert(is.finite(out$breakdown_M), "breakdown finite")
  assert(all(c("target", "target_label", "l_vec", "significant_original",
               "breakdown_censored") %in% names(out)), "new output fields present")
})

# ## TWFE diagnostics
sim_panel <- function(seed, gs, always, n = 60, T = 10) {
  set.seed(seed)
  g <- sample(gs, n, replace = TRUE)
  if (always) g[1:10] <- 1
  d <- expand.grid(id = 1:n, t = 1:T)
  d$g <- g[d$id]
  d$D <- as.integer(d$g > 0 & d$t >= d$g)
  d$y <- 0.1 * d$id / n + 0.2 * d$t + ifelse(d$D == 1, 1 + 0.5 * (d$t - d$g), 0) +
    rnorm(nrow(d), 0, 0.1)
  d
}
check("Bacon forbidden share includes Later vs Always Treated", {
  d <- sim_panel(1, c(2, 4, 6, 8, 0), always = TRUE)
  b <- run_bacon_decomp(d, "y", "id", "t", "D")
  w <- function(ty) sum(vapply(b$by_type, function(x) if (x$type == ty) x$total_weight else 0, 0))
  always <- w("Later vs Always Treated")
  assert(always > 0.1, "simulation must contain Later vs Always Treated comparisons")
  near(b$forbidden_weight_pct, 100 * (w("Later vs Earlier Treated") + always), 1e-8,
       "forbidden share = Earlier + Always types")
  assert(b$forbidden_weight_pct > 100 * w("Later vs Earlier Treated") + 5,
         "old definition (Earlier only) would understate the share")
})
check("negative-weight severity can reach SEVERE and keeps old fields", {
  d <- sim_panel(1, c(2, 4, 6, 8, 0), always = TRUE)
  wt <- run_twfe_weights(d, "y", "id", "t", "D")
  assert(wt$negative_weight_pct < 50, "legacy share is capped below 50% by construction")
  assert(wt$severity == "SEVERE", paste("expected SEVERE, got", wt$severity))
  near(wt$negative_weight_sum, abs(wt$sum_negative), 1e-12, "negative_weight_sum = |sum_minus|")
  near(wt$negative_cell_share_pct, 100 * wt$n_negative / (wt$n_negative + wt$n_positive),
       1e-9, "cell share")
  near(wt$sensitivity_ratio, wt$sensibility / abs(wt$beta), 1e-12, "sigma_fe/|beta|")
  assert(all(c("negative_weight_pct", "n_positive", "sum_positive", "beta") %in% names(wt)),
         "legacy field names kept")
})
check("summarize_twfe_weights bands (hand-made inputs)", {
  mk <- function(sp, sm, np, nn, beta, sens) list(sum_plus = sp, sum_minus = sm,
        nr_plus = np, nr_minus = nn, beta = beta, sensibility = sens)
  assert(summarize_twfe_weights(mk(1.002, -0.002, 99, 1, 1, 5))$severity == "MINIMAL", "minimal")
  assert(summarize_twfe_weights(mk(1.06, -0.06, 95, 5, 1, 5))$severity == "MODERATE", "moderate by |s-|")
  assert(summarize_twfe_weights(mk(1.002, -0.002, 99, 1, 1, 0.3))$severity == "SEVERE", "severe by sensitivity")
})

# ## Step 1 checks
check("always-treated message says drop, never recode as never-treated", {
  d <- expand.grid(id = 1:6, year = 2000:2005)
  d$g <- c(2000, 2002, 2003, 0, 0, 1990)[d$id]
  msg <- tryCatch(check_already_treated(d, "id", "year", "g"), warning = conditionMessage)
  assert(is.character(msg), "expected a warning")
  assert(grepl("DROP", msg, fixed = TRUE) && grepl("Do NOT recode", msg, fixed = TRUE),
         "message must recommend dropping")
  assert(!grepl("Reclassify", msg), "must not recommend reclassifying as never-treated")
})
check("sentinel check only flags first-treatment periods after the last period", {
  d <- expand.grid(id = 1:4, year = 2000:2005)
  d$g <- c(1990, 2002, 9999, 0)[d$id]
  flagged <- quiet(check_sentinel_values(d, "id", "year", "g"))
  assert(identical(as.numeric(flagged), 9999), "only 9999 (after last period) is flagged")
})
check("CANONICAL with no comparison group does not claim TWFE is valid", {
  d <- expand.grid(id = 1:5, year = 2000:2005)
  d$g <- 2003
  out <- capture.output(prof <- profile_did_design(d, "id", "year", "g"))
  assert(prof$timing == "CANONICAL" && prof$route == "NONE", "route must be NONE")
  assert(!prof$has_comparison_group, "has_comparison_group FALSE")
  txt <- paste(out, collapse = "\n")
  assert(grepl("NO valid comparison group", txt, fixed = TRUE) &&
           !grepl("TWFE is valid", txt, fixed = TRUE), "message wrong")
  d$g[1:2] <- 0
  out2 <- capture.output(prof2 <- profile_did_design(d, "id", "year", "g"))
  assert(prof2$route == "CANONICAL" && prof2$has_comparison_group, "never-treated => CANONICAL")
})

# ## Report formatting
check("report prints small numbers without rounding them to zero", {
  assert(fmt_num(4.6e-5) != "0.0000" && grepl("4.6e-05", fmt_num(4.6e-5)), "fmt_num small")
  env <- list(overall = list(att = 0.0123, se = 4.6e-5, ci_lower = 0.0122, ci_upper = 0.0124),
              metadata = list(estimator = "x", n_obs = 10, n_units = 5, n_cohorts = 1))
  txt <- render_estimate_envelope(env, "est1")
  assert(grepl("4.6e-05", txt, fixed = TRUE) && !grepl("0.0000", txt, fixed = TRUE),
         paste("SE rounded away:", txt))
})
honest_obj <- function(...) {
  base <- list(method = "relative_magnitudes", m_col = "Mbar", n_pre = 3, n_post = 4,
               robust = data.frame(Mbar = c(0, 1, 2), lb = c(0.4, 0.3, 0.2), ub = c(1, 1, 1)),
               original = list(lb = 0.4, ub = 1), significant_original = TRUE,
               breakdown_M = 2, breakdown_censored = TRUE,
               target_label = "average of post-period effects e=0..3")
  modifyList(base, list(...))
}
check("report states target and 'at least' for censored breakdown", {
  txt <- render_honest_result(honest_obj(), "h1")
  assert(grepl("HonestDiD target: average of post-period effects e=0..3", txt, fixed = TRUE), "target")
  assert(grepl("at least 2", txt, fixed = TRUE), "at least wording")
  assert(grepl("Definition: the largest tested Mbar whose robust CI still excludes zero", txt, fixed = TRUE),
         "definition")
  assert(!grepl("robust to all tested", txt), "must not claim robust to all tested M")
  txt0 <- render_honest_result(honest_obj(significant_original = FALSE, breakdown_M = 0,
                                          breakdown_censored = FALSE), "h2")
  assert(grepl("breakdown Mbar: 0 (the original CI already covers zero)", txt0, fixed = TRUE), "zero case")
})

check("report rounds the breakdown down and signs the negative-weight sum", {
  txt <- render_honest_result(honest_obj(breakdown_M = 0.4769, breakdown_censored = FALSE), "h3")
  assert(grepl("0.476 (rounded down)", txt, fixed = TRUE), paste("breakdown rounding:", txt))
  tw <- list(overall_severity = "MILD", bacon = NULL, recommendation = "use a robust estimator",
             weights = list(severity = "MILD", negative_weight_sum = 0.01085, negative_cell_share_pct = 6.87,
                            n_positive = 271L, n_negative = 20L, sensitivity_ratio = 2.26, beta = -0.0365))
  txt_w <- render_twfe_diagnostic(tw, "twfe_1")
  assert(grepl("negative weights sum to -0.01085", txt_w, fixed = TRUE), paste("signed sum:", txt_w))
  assert(grepl("describe the comparisons", txt_w, fixed = TRUE), "TWFE diagnostics scope")
})
report_env <- function() list(
  overall = list(att = -0.0398, se = 0.0118, ci_lower = -0.063, ci_upper = -0.0167),
  event_study = list(),
  metadata = list(estimator = "cs", n_obs = 2500, n_units = 500, n_cohorts = 3,
                  control_group = "nevertreated",
                  clusters = list(var = "state", unit_level = FALSE, n_clusters = 29L,
                                  n_treated_clusters = 13L, n_never_treated_clusters = 16L,
                                  applied = TRUE),
                  reliability_notes = list("Some event times rest on fewer than 10 treated clusters of state (e = 2: 1; e = 3: 1).")))
check("report names the estimator, its estimand and its clusters", {
  txt <- render_estimate_envelope(report_env(), "estimate_1")
  assert(grepl("### Callaway–Sant'Anna", txt, fixed = TRUE), paste("heading:", txt))
  assert(grepl("treated unit-periods", txt, fixed = TRUE), "estimand")
  assert(grepl("cluster by state: 29 clusters, 13 with treated units", txt, fixed = TRUE), "clusters")
  assert(grepl("e = 2: 1; e = 3: 1", txt, fixed = TRUE), "notes")
})
check("report gives the bias a detectable trend implies for the target", {
  pw <- list(reference_period = -1L, target = list(target = "overall_att", estimate = -0.0398),
             detectable_slopes = list(list(target_power = 0.8, slope = 0.0058, implied_bias = 0.009,
                                           bias_ratio = 0.226)))
  txt <- render_power_result(pw, "power_1")
  assert(grepl("would bias the overall ATT by 0.009 (23% of its estimate)", txt, fixed = TRUE),
         paste("power:", txt))
  assert(grepl("would bias the overall ATT by 0.009", render_summary(list(power_1 = list(
    id = "power_1", kind = "power_result", obj = pw))), fixed = TRUE), "summary carries the bias")
})
check("report opens with a summary and ends with the session objects", {
  items <- list(
    design_profile_1 = list(id = "design_profile_1", kind = "design_profile", obj = list(
      route = "STAGGERED", timing = "staggered", n_units = 500, n_periods = 5, n_cohorts = 3,
      cohort_dates = c(2004, 2006, 2007), ever_treated = 191, never_treated = 309,
      assignment_levels = list(list(var = "state", n_groups = 29L, n_treated_groups = 13L)))),
    estimate_1 = list(id = "estimate_1", kind = "estimate",
                      obj = structure(list(), did_envelope = report_env())),
    power_1 = list(id = "power_1", kind = "power_result", obj = list(reference_period = -1L,
      detectable_slopes = list(list(target_power = 0.5, slope = 0.0039),
                               list(target_power = 0.8, slope = 0.0058)))),
    honest_1 = list(id = "honest_1", kind = "honest_result", obj = honest_obj(
      breakdown_M = 0.4769, breakdown_censored = FALSE, target_estimate = -0.0774,
      notes = list("The target uses event times that rest on fewer than 10 treated clusters of state (e = 2: 1)."))))
  txt <- render_summary(items)
  for (part in c("## Summary", "Callaway–Sant'Anna", "-0.0398", "treated unit-periods",
                 "average of post-period effects e=0..3", "-0.0774", "0.476 (rounded down)",
                 "0.0058", "cluster by it", "### Cautions")) {
    assert(grepl(part, txt, fixed = TRUE), paste("summary lacks", part, "\n", txt))
  }
  head <- report_header(as.POSIXct("2026-12-09 12:00:00", tz = "UTC"))
  assert(!grepl("Handles included", head, fixed = TRUE), "no handle count in the header")
  app <- render_appendix(items)
  assert(grepl("## Session objects", app, fixed = TRUE) && grepl("`honest_1`", app, fixed = TRUE),
         "appendix lists the handles")
})

# ## Reference period handling
check("anticipation: reference -2 splits pre/post and zero-weights anticipation periods", {
  es_a <- list(betahat = c(0.01, -0.01, 0.05, 0.2, 0.3), sigma = diag(0.01^2, 5),
               tVec = c(-4, -3, -1, 0, 1), reference_period = -2L, estimator = "cs",
               base_period = "universal")
  ps <- split_event_study_periods(es_a, -2)
  assert(ps$n_pre == 2 && ps$n_post == 3 && identical(as.integer(ps$tVec), c(-4L, -3L, -1L, 0L, 1L)),
         "pre = tVec < ref, post = tVec > ref; e=-1 must be kept")
  t1 <- resolve_target_l_vec(ps, "post_average")
  near(t1$l_vec, c(0, 0.5, 0.5), 1e-12, "post_average weights e >= 0 only")
  assert(grepl("anticipation", t1$target_label), "label mentions anticipation periods")
  t2 <- resolve_target_l_vec(ps, "first_post")
  near(t2$l_vec, c(0, 1, 0), 1e-12, "first_post is e = 0")
})
check("handle reference is the default; a different caller value warns", {
  es_a <- list(betahat = c(0.01, -0.01, 0.05, 0.2, 0.3), sigma = diag(0.05^2, 5),
               tVec = c(-4, -3, -1, 0, 1), reference_period = -2L, estimator = "cs",
               base_period = "universal")
  out <- quiet(run_power_analysis(es_a, list(target_powers = 0.5)))
  assert(out$reference_period == -2, "power default reference must come from the handle")
  w <- character()
  withCallingHandlers(run_power_analysis(es_a, list(target_powers = 0.5, reference_period = -1)),
    warning = function(x) { w <<- c(w, conditionMessage(x)); invokeRestart("muffleWarning") })
  assert(any(grepl("differs from the event study's reference period", w)), "mismatch warning")
  plain <- toy_es()
  assert(quiet(run_power_analysis(plain, list(target_powers = 0.5)))$reference_period == -1,
         "fallback -1 for handles without a reference")
})
check("base_period varying is rejected by power and HonestDiD", {
  es_v <- modifyList(toy_es(), list(estimator = "cs", base_period = "varying", reference_period = -1L))
  for (f in list(function() run_power_analysis(es_v, list()), function() run_honest_sensitivity(es_v, fast))) {
    err <- tryCatch(quiet(f()), error = conditionMessage)
    assert(is.character(err) && grepl("universal", err), "varying base period must stop with advice")
  }
})
check("non-contiguous event times warn", {
  es_g <- list(betahat = rep(0.01, 4), sigma = diag(0.01^2, 4), tVec = c(-5, -3, 0, 1))
  w <- character()
  withCallingHandlers(split_event_study_periods(es_g, -1),
    warning = function(x) { w <<- c(w, conditionMessage(x)); invokeRestart("muffleWarning") })
  assert(any(grepl("not contiguous", w)), "gap warning")
  w <- character()
  withCallingHandlers(split_event_study_periods(toy_es(), -1),
    warning = function(x) { w <<- c(w, conditionMessage(x)); invokeRestart("muffleWarning") })
  assert(length(w) == 0, "no warning for a contiguous design")
})

# ## Power analysis
check("power analysis has no alpha, passes referencePeriod, trend = slope*(t-ref)", {
  assert(!("alpha" %in% names(formals(run_power_analysis))), "unexpected arg")
  es <- toy_es(post = c(0.5, 0.5), pre = c(0.02, -0.01, 0.01), se = 0.05)
  out <- quiet(run_power_analysis(es, list(reference_period = -1, target_powers = c(0.5, 0.8))))
  assert(is.null(out$alpha), "alpha must not be returned")
  s <- vapply(out$detectable_slopes, function(x) x$slope, 0)
  assert(all(is.finite(s)) && s[2] > s[1], "slopes finite and increasing with power")
  tv <- out$tVec
  direct <- pretrends::slope_for_power(sigma = es$sigma[tv %in% es$tVec, , drop = FALSE],
                                       targetPower = 0.5, tVec = es$tVec, referencePeriod = -1)
  near(s[1], direct, 1e-9, "matches pretrends::slope_for_power with referencePeriod = -1")
})

check("power reports the bias a detectable trend implies for the target", {
  es_p <- toy_es(post = c(0.5, 0.5), pre = c(0.02, -0.01, 0.01), se = 0.05)
  es_p$event_composition <- list(list(event_time = 0, n_treated_units = 30L),
                                 list(event_time = 1, n_treated_units = 10L))
  out <- quiet(run_power_analysis(es_p, list(target_powers = c(0.5, 0.8))))
  assert(identical(out$target$target, "overall_att"), "power uses the HonestDiD default target")
  l <- c(30, 10) / 40
  near(out$target$estimate, sum(l * c(0.5, 0.5)), 1e-12, "target estimate")
  # The hypothesized trend is slope * (t - reference); here the reference is -1.
  for (s in out$detectable_slopes) {
    near(s$implied_bias, s$slope * sum(l * c(1, 2)), 1e-12, "implied bias")
    near(s$bias_ratio, abs(s$implied_bias) / abs(out$target$estimate), 1e-12, "bias ratio")
  }
  pa <- quiet(run_power_analysis(es_p, list(target_powers = 0.8, target = "post_average")))
  near(pa$detectable_slopes[[1]]$implied_bias, pa$detectable_slopes[[1]]$slope * 1.5, 1e-12,
       "post_average: mean distance from the reference is 1.5")
})
check("HonestDiD notes a target that averages event times with few treated clusters", {
  times <- c(-4, -3, -2, 0, 1, 2, 3)
  counts <- c(9L, 12L, 12L, 13L, 4L, 1L, 1L)
  es_sa <- sa_event_study()
  es_thin <- es_sa
  es_thin$clusters <- list(var = "state", unit_level = FALSE)
  es_thin$event_composition <- lapply(seq_along(times), function(i)
    list(event_time = times[i], n_treated_clusters = counts[i]))
  notes <- unlist(quiet(run_honest_sensitivity(es_thin, fast))$notes)
  assert(length(notes) == 1L && grepl("e = 1: 4; e = 2: 1; e = 3: 1", notes, fixed = TRUE) &&
         grepl("treated clusters of state", notes, fixed = TRUE),
         paste("post-average note:", paste(notes, collapse = " | ")))
  first <- quiet(run_honest_sensitivity(es_thin, c(fast, list(target = "first_post"))))
  assert(length(unlist(first$notes)) == 0L, "the first post period has 13 treated clusters: no note")
  assert(length(unlist(quiet(run_honest_sensitivity(es_sa, fast))$notes)) == 0L,
         "no composition recorded, no note")
})

# ## Setup check
check("ping lists missing packages and the command that installs them", {
  BRIDGE_DIR <- file.path(mcp_dir, "r")
  source(file.path(mcp_dir, "r", "package_provenance.R"))
  entries <- list(list(name = "stats", install = "required"),
                  list(name = "notapkg.did1", install = "required"),
                  list(name = "notapkg.did2", install = "optional"),
                  list(name = "notapkg.did3", install = "manual"))
  st <- did_setup_status(entries, "/opt/did mcp/r/install_packages.R")
  assert(identical(st$ready, FALSE), "a missing required package means not ready")
  assert(identical(unlist(st$missing_required), "notapkg.did1") &&
         identical(unlist(st$missing_optional), "notapkg.did2"), "missing lists")
  assert(identical(st$install_command, "Rscript '/opt/did mcp/r/install_packages.R' --required-only"),
         paste("command:", st$install_command))
  opt_only <- did_setup_status(entries[c(1, 3)], "/x/install_packages.R")
  assert(isTRUE(opt_only$ready) && identical(opt_only$install_command, "Rscript '/x/install_packages.R'"),
         "only optional packages missing: ready, with the full install command")
  none <- did_setup_status(entries[1], "/x/install_packages.R")
  assert(isTRUE(none$ready) && is.null(none$install_command), "nothing missing, no command")
  real <- did_runtime_setup()
  assert(is.logical(real$ready) && grepl("install_packages.R", real$installer, fixed = TRUE),
         "the registry-backed check runs and names this copy's installer")
})

check("treated-unit weights work for event studies past e = 9", {
  comp <- lapply(0:11, function(e) list(event_time = e, n_treated_units = 12L - e,
                                        n_treated_clusters = 12L - e))
  assert(identical(treated_units_at(comp, 0:11), as.numeric(12:1)), "two-digit event times are found")
  assert(identical(treated_units_at(comp, c(2L, 10L)), c(10, 2)), "mixed widths are found")
})

check("a target cut by the HonestDiD window says so and skips the SE comparison", {
  ps <- list(tVec = c(-2, 0, 1, 2), post_idx = 2:4, n_post_raw = 4L, dropped_post = 3L)
  comp <- lapply(0:3, function(e) list(event_time = e, n_treated_units = 10L, n_treated_clusters = 10L))
  tgt <- resolve_target_l_vec(ps, NULL, NULL, comp)
  assert(identical(tgt$target, "overall_att") && grepl("window only", tgt$target_label),
         "the label says the window cuts the target")
  es <- list(source_overall = list(att = -0.04, se = 0.03))
  assert(length(fixed_weight_notes(es, tgt$target, 0.01, truncated = TRUE)) == 0L,
         "no SE comparison for a cut target")
  assert(length(fixed_weight_notes(es, tgt$target, 0.01)) == 1L,
         "the SE comparison still runs for the full target")
  assert(identical(tgt$left_out, 3), "the cut event time is recorded")
  notes <- tgt$notes
  assert(length(notes) == 1L && grepl("e = 3", notes[[1]]) && grepl("max_post_periods", notes[[1]]),
         "a note names the left-out event times")
  full <- resolve_target_l_vec(modifyList(ps, list(dropped_post = integer(), tVec = c(-2, 0, 1, 2, 3),
                                                   post_idx = 2:5)), NULL, NULL, comp)
  assert(length(full$notes) == 0L && length(full$left_out) == 0L, "no note when nothing is cut")
})

check("a target trimmed before Step 5 (max_e) is not called the overall ATT", {
  ps <- list(tVec = c(-2, 0, 1, 2), post_idx = 2:4, n_post_raw = 3L, dropped_post = integer())
  comp <- lapply(0:2, function(e) list(event_time = e, n_treated_units = 10L, n_treated_clusters = 10L))
  tgt <- resolve_target_l_vec(ps, NULL, NULL, comp, all_post_times = list(0, 1, 2, 3))
  assert(grepl("window only", tgt$target_label) && identical(tgt$left_out, 3),
         "event times the sample observes but the event study lacks count as cut")
  assert(any(grepl("e = 3", unlist(tgt$notes))), "the note names them")
  power <- power_target(c(-2, 0, 1, 2), c(0, -0.04, -0.05, -0.06), -1, list(), comp, list(0, 1, 2, 3))
  assert(grepl("window only", power$target_label) && length(power$notes) == 1L,
         "the power target says so too")
})

check("a default target that cannot weight by treated units says why", {
  ps <- list(tVec = c(-2, 0, 1), post_idx = 2:3, n_post_raw = 2L, dropped_post = integer())
  comp <- list(list(event_time = 0, n_treated_units = 10L, n_treated_clusters = 10L),
               list(event_time = 1, n_treated_units = 0L, n_treated_clusters = 0L))
  tgt <- resolve_target_l_vec(ps, NULL, NULL, comp)
  assert(identical(tgt$target, "post_average") && any(grepl("equal weights", unlist(tgt$notes))),
         "the fallback to post_average is noted")
})

check("the report rounds breakdowns down without floating-point slips", {
  assert(identical(fmt_floor3(4.007), "4.007"), "4.007 stays 4.007")
  assert(identical(fmt_floor3(0.390625), "0.39"), "0.390625 rounds down to 0.39")
  assert(identical(fmt_floor3(0.000437), "0.00043"), "small values keep two significant digits")
  assert(identical(fmt_floor3(2), "2"), "whole numbers print plainly")
  assert(identical(fmt_floor3(0.0003), "0.0003") && identical(fmt_floor3(0.0001), "0.0001"),
         "small values print without scientific notation")
})

check("the replay compares strings and ignores only local paths and date-times", {
  cases <- jsonlite::fromJSON(file.path(mcp_dir, "src", "replay", "scrub-cases.json"))$cases
  for (i in seq_len(nrow(cases))) {
    folders <- sub("[\\\\/]+$", "", as.character(unlist(cases$folders[[i]])))
    got <- replay_scrub_text(cases$input[i], folders)
    assert(identical(got, cases$expected[i]),
           sprintf("scrub case %d: '%s' gave '%s'", i, cases$input[i], got))
  }
  assert(length(replay_compare(list(status = "converged", est = "cs"),
                               list(status = "failed", est = "sa"))) == 2L,
         "changed strings are differences")
  assert(length(replay_compare(list(note = "Wrote report.md"),
                               list(note = "Wrote /Users/b/My Drive/out/report.md"))) == 0L,
         "local paths reduce to base names before the comparison")
  assert(length(replay_compare(list(path = "a/x.png"), list(path = "/tmp/y.png"))) == 0L,
         "path fields are ignored")
  assert(length(replay_compare(list(preview = "# Report\nGenerated 2026-12-09 22:49. Summary"),
                               list(preview = "# Report\nGenerated 2026-12-10 08:05. Summary"))) == 0L,
         "the report's generation time is not a difference")
  assert(length(replay_compare(list(at = "run at 2026-12-09T22:49:07.5Z"),
                               list(at = "run at 2026-12-10T08:05:59Z"))) == 0L,
         "ISO date-times are not differences")
  assert(length(replay_compare(list(preview = "Generated 2026-12-09 22:49. ATT -0.0398"),
                               list(preview = "Generated 2026-12-09 22:49. ATT -0.0412"))) == 1L,
         "other text in a line with a date-time is still compared")
  assert(length(replay_compare(list(period = "2004-01-01"), list(period = "2005-01-01"))) == 1L,
         "a date without a time is data and is compared")
})

cat(sprintf("\nAll %d inference contract checks passed\n", passed))
