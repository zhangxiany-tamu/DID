#!/usr/bin/env Rscript
# Contracts for Steps 1, 2, 4, 5 and the report. Inputs are built directly
# (SA via fixest::sunab + HonestDiD:::sunab_beta_vcv, simulated panels), not by
# the Step 3 estimators.
# Run: cd mcp/scripts && Rscript test-inference-contracts.R
#
# ## Contents
# - [Setup](#setup)
# - [HonestDiD target](#honestdid-target)
# - [Breakdown](#breakdown)
# - [Smoothness grid](#smoothness-grid)
# - [TWFE diagnostics](#twfe-diagnostics)
# - [Step 1 checks](#step-1-checks)
# - [Report formatting](#report-formatting)
# - [Power analysis](#power-analysis)

# ## Setup
script_arg <- grep("^--file=", commandArgs(FALSE), value = TRUE)
mcp_dir <- dirname(dirname(normalizePath(
  gsub("~+~", " ", sub("^--file=", "", script_arg[[1]]), fixed = TRUE))))
for (file in c("object_store.R", "step1_recode.R", "step1_profile.R",
               "step1_checks.R", "step2_twfe.R", "step4_power.R",
               "step5_sensitivity.R", "step6_report.R")) {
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

cat(sprintf("\nAll %d inference contract checks passed\n", passed))
