# ============================================================================
# did-mcp — Step 5: did_honest_sensitivity
# ============================================================================
# Wraps HonestDiD::createSensitivityResults{,_relativeMagnitudes} +
# constructOriginalCS. Takes a Phase-3 event_study handle (betahat, sigma,
# tVec) and returns robust confidence intervals at each M alongside the
# original (non-robust) CI plus the breakdown M.
#
# Target parameter: HonestDiD's own default `l_vec` is the FIRST post-period
# effect. We default to the equally weighted average of the post-period
# effects (`target = "post_average"`) and pass `l_vec` to all three HonestDiD
# calls so the original CI, robust CIs and breakdown refer to one estimand.
#
# Breakdown M: the largest tested M whose robust CI still excludes zero
# (Rambachan-Roth breakdown value). 0 when the original CI already covers 0.
#
# Convention: betahat/sigma/tVec exclude the reference period (typically
# t = -1). numPrePeriods = count(tVec < reference); numPostPeriods = count(tVec > reference).
# Event times must be ordered ascending within the pre and post blocks.
# ============================================================================

# ---- Period split -----------------------------------------------------------

split_event_study_periods <- function(es, reference_period = -1,
                                       max_pre_periods = NULL,
                                       max_post_periods = NULL) {
  tVec <- as.integer(es$tVec)
  # Guard: event-study should not include the reference period — HonestDiD
  # assumes it is already omitted.
  if (reference_period %in% tVec) {
    keep <- tVec != reference_period
    tVec <- tVec[keep]
    es$betahat <- as.numeric(es$betahat)[keep]
    es$sigma   <- as.matrix(es$sigma)[keep, keep, drop = FALSE]
  }

  # HonestDiD expects betahat ordered [pre..., post...] with pre in ascending
  # event time (most-negative first) and post in ascending. Reorder to match.
  ord <- order(tVec)
  tVec <- tVec[ord]
  betahat <- as.numeric(es$betahat)[ord]
  sigma   <- as.matrix(es$sigma)[ord, ord, drop = FALSE]

  # Window cap — HonestDiD's ARP CI scales badly with n_pre. Keep only the
  # `max_pre_periods` most-recent pre periods and the earliest `max_post_periods`
  # post periods by default. `NULL` / non-finite means no cap.
  pre_mask  <- tVec < reference_period
  post_mask <- tVec > reference_period
  n_pre_raw  <- sum(pre_mask)
  n_post_raw <- sum(post_mask)
  dropped_pre  <- integer(0)
  dropped_post <- integer(0)
  if (!is.null(max_pre_periods) && is.finite(max_pre_periods) && n_pre_raw > max_pre_periods) {
    pre_tvec <- tVec[pre_mask]
    # Keep the largest (closest-to-zero) pre event times.
    cutoff <- sort(pre_tvec, decreasing = TRUE)[as.integer(max_pre_periods)]
    keep_pre <- tVec >= cutoff | !pre_mask
    dropped_pre <- tVec[pre_mask & !keep_pre]
    tVec <- tVec[keep_pre]
    betahat <- betahat[keep_pre]
    sigma <- sigma[keep_pre, keep_pre, drop = FALSE]
  }
  if (!is.null(max_post_periods) && is.finite(max_post_periods) && n_post_raw > max_post_periods) {
    post_mask2 <- tVec > reference_period
    post_tvec  <- tVec[post_mask2]
    cutoff <- sort(post_tvec, decreasing = FALSE)[as.integer(max_post_periods)]
    keep_post <- tVec <= cutoff | !post_mask2
    dropped_post <- tVec[post_mask2 & !keep_post]
    tVec <- tVec[keep_post]
    betahat <- betahat[keep_post]
    sigma <- sigma[keep_post, keep_post, drop = FALSE]
  }

  pre_idx  <- which(tVec < reference_period)
  post_idx <- which(tVec > reference_period)
  warn_if_noncontiguous(tVec, reference_period, "did_honest_sensitivity")

  list(
    reference_period = as.integer(reference_period),
    tVec = tVec,
    betahat = betahat,
    sigma = sigma,
    pre_idx = pre_idx,
    post_idx = post_idx,
    n_pre = length(pre_idx),
    n_post = length(post_idx),
    dropped_pre  = as.integer(dropped_pre),
    dropped_post = as.integer(dropped_post),
    n_pre_raw    = n_pre_raw,
    n_post_raw   = n_post_raw
  )
}

# ---- Constants --------------------------------------------------------------

TARGET_POST_AVERAGE <- "post_average"
TARGET_FIRST_POST   <- "first_post"
VALID_TARGETS       <- c(TARGET_POST_AVERAGE, TARGET_FIRST_POST)
# Relative-magnitudes ARP CIs cost ~2.3 s per Mbar on a 4-pre/4-post design
# (mpdta), so the default grid is coarse and the breakdown is refined by
# bisection between the last excluding and first covering grid point.
DEFAULT_MBAR_GRID   <- c(0, 0.5, 1, 1.5, 2)
BREAKDOWN_BISECTION_STEPS <- 6L

# ---- Target (l_vec) ---------------------------------------------------------

format_event_range <- function(t) {
  if (length(t) == 1) return(sprintf("e=%d", t))
  sprintf("e=%d..%d", min(t), max(t))
}

# Resolves the HonestDiD target weights over the (possibly trimmed) post
# periods. `l_vec` overrides `target`. Returns list(l_vec, target, target_label).
resolve_target_l_vec <- function(ps, target = NULL, l_vec = NULL) {
  post_t <- ps$tVec[ps$post_idx]
  n_post <- length(post_t)

  if (!is.null(l_vec)) {
    l <- suppressWarnings(as.numeric(unlist(l_vec)))
    if (anyNA(l) || any(!is.finite(l))) {
      stop("did_honest_sensitivity: `l_vec` must be a numeric vector without NA/Inf.",
           call. = FALSE)
    }
    if (length(l) == ps$n_post_raw && length(l) != n_post) {
      kept <- ps$tVec[ps$post_idx]
      all_post <- sort(c(kept, ps$dropped_post))
      l <- l[match(kept, all_post)]
      warning("did_honest_sensitivity: `l_vec` had one weight per original post period; ",
              "weights for trimmed post periods were dropped (not renormalised).",
              call. = FALSE)
    }
    if (length(l) != n_post) {
      stop(sprintf(
        "did_honest_sensitivity: `l_vec` has length %d but there are %d post-treatment periods (e=%s).",
        length(l), n_post, paste(post_t, collapse = ",")), call. = FALSE)
    }
    return(list(l_vec = l, target = "custom",
                target_label = sprintf("custom weighted combination of post-period effects %s",
                                       format_event_range(post_t))))
  }

  target <- target %||% TARGET_POST_AVERAGE
  if (!target %in% VALID_TARGETS) {
    stop(sprintf("did_honest_sensitivity: target must be one of %s (got '%s')",
                 paste(VALID_TARGETS, collapse = ", "), target), call. = FALSE)
  }
  # Periods between the reference and e = 0 are anticipation periods: they stay
  # in the HonestDiD post block but carry weight 0 in the target.
  at_or_after <- post_t >= 0
  if (!any(at_or_after)) {
    stop("did_honest_sensitivity: no post-treatment event time e >= 0 is available for the target.",
         call. = FALSE)
  }
  note <- if (any(!at_or_after)) sprintf(
    "; anticipation periods %s get weight 0", format_event_range(post_t[!at_or_after])) else ""
  if (target == TARGET_FIRST_POST) {
    l <- as.numeric(seq_len(n_post) == which(at_or_after)[1])
    return(list(l_vec = l, target = target,
                target_label = sprintf("first post-period effect (e=%d)%s",
                                       post_t[at_or_after][1], note)))
  }
  l <- ifelse(at_or_after, 1 / sum(at_or_after), 0)
  list(l_vec = l, target = target,
       target_label = sprintf("average of post-period effects %s%s",
                              format_event_range(post_t[at_or_after]), note))
}

# ---- Breakdown M search -----------------------------------------------------

ci_excludes_zero <- function(lb, ub) {
  is.finite(lb) & is.finite(ub) & (lb > 0 | ub < 0)
}

# Largest tested M whose robust CI excludes 0. Walks the grid in ascending M
# and stops at the first M whose CI covers 0 (or is not finite), so a stray
# numerical non-monotonicity cannot raise the breakdown past a covering M.
#   significant_original = FALSE  -> breakdown_M = 0
#   every tested M excludes 0     -> breakdown_M = largest tested M, censored
find_breakdown_M <- function(results, m_col = "Mbar", significant_original = TRUE) {
  empty <- list(breakdown_M = 0, breakdown_censored = FALSE,
                last_excluding_M = NA_real_, first_covering_M = NA_real_)
  if (!isTRUE(significant_original)) return(empty)
  if (!(m_col %in% names(results)) || nrow(results) == 0) {
    stop("find_breakdown_M: results must have an M column and at least one row.",
         call. = FALSE)
  }
  results <- results[order(results[[m_col]]), , drop = FALSE]
  excl <- ci_excludes_zero(results$lb, results$ub)
  m <- as.numeric(results[[m_col]])
  first_cover <- which(!excl)[1]
  if (is.na(first_cover)) {
    return(list(breakdown_M = max(m), breakdown_censored = TRUE,
                last_excluding_M = max(m), first_covering_M = NA_real_))
  }
  last_excl <- if (first_cover > 1) m[first_cover - 1] else NA_real_
  list(breakdown_M = if (is.na(last_excl)) 0 else last_excl,
       breakdown_censored = FALSE,
       last_excluding_M = last_excl, first_covering_M = m[first_cover])
}

# Bisection between a tested excluding M (`lo`) and a tested covering M (`hi`).
# `eval_ci(m)` returns c(lb, ub). Returns the largest evaluated M that
# excludes 0 and the evaluated points.
refine_breakdown <- function(eval_ci, lo, hi, steps = BREAKDOWN_BISECTION_STEPS) {
  points <- data.frame(M = numeric(0), lb = numeric(0), ub = numeric(0))
  for (k in seq_len(steps)) {
    mid <- (lo + hi) / 2
    ci <- eval_ci(mid)
    points <- rbind(points, data.frame(M = mid, lb = ci[1], ub = ci[2]))
    if (ci_excludes_zero(ci[1], ci[2])) lo <- mid else hi <- mid
  }
  list(breakdown_M = lo, upper_bound_M = hi, points = points)
}

# ---- HonestDiD calls --------------------------------------------------------

honest_grid <- function(ps, method, params, l_vec) {
  common <- list(betahat = ps$betahat, sigma = ps$sigma,
                 numPrePeriods = ps$n_pre, numPostPeriods = ps$n_post,
                 l_vec = l_vec)
  if (method == "relative_magnitudes") {
    run <- function(grid) {
      do.call(HonestDiD::createSensitivityResults_relativeMagnitudes,
              c(common, list(Mbarvec = grid)))
    }
    grid <- as.numeric(params$Mbarvec %||% DEFAULT_MBAR_GRID)
    return(list(run = run, grid = grid, m_col = "Mbar"))
  }
  smooth_method <- params$smoothness_method %||% "FLCI"
  run <- function(grid) {
    do.call(HonestDiD::createSensitivityResults,
            c(common, list(method = smooth_method, Mvec = grid)))
  }
  grid <- if (is.null(params$Mvec)) NULL else as.numeric(params$Mvec)
  list(run = run, grid = grid, m_col = "M")
}

# ---- Core runner ------------------------------------------------------------

run_honest_sensitivity <- function(es, params) {
  if (!requireNamespace("HonestDiD", quietly = TRUE)) {
    stop("did_honest_sensitivity requires the `HonestDiD` package. Run mcp/r/install_packages.R.",
         call. = FALSE)
  }

  method <- params$method %||% "relative_magnitudes"
  if (!method %in% c("relative_magnitudes", "smoothness")) {
    stop(sprintf("did_honest_sensitivity: method must be relative_magnitudes or smoothness (got '%s')", method),
         call. = FALSE)
  }

  reference_period <- resolve_reference_period(es, params$reference_period,
                                               "did_honest_sensitivity")
  # Default to a +-5 window so HonestDiD finishes in reasonable time. The ARP
  # CI computation inside createSensitivityResults_relativeMagnitudes scales
  # badly with n_pre (a 10-pre event study costs ~70s per Mbar). Callers can
  # override to NA/NULL to disable the cap.
  max_pre_periods  <- if (is.null(params$max_pre_periods))  5L else suppressWarnings(as.integer(params$max_pre_periods))
  max_post_periods <- if (is.null(params$max_post_periods)) 5L else suppressWarnings(as.integer(params$max_post_periods))
  ps <- split_event_study_periods(
    es,
    reference_period = reference_period,
    max_pre_periods  = max_pre_periods,
    max_post_periods = max_post_periods
  )

  if (ps$n_pre == 0) {
    stop("did_honest_sensitivity: event study has no pre-treatment periods. Cannot run sensitivity.",
         call. = FALSE)
  }
  if (ps$n_post == 0) {
    stop("did_honest_sensitivity: event study has no post-treatment periods. Cannot run sensitivity.",
         call. = FALSE)
  }

  if (length(ps$dropped_pre) > 0 || length(ps$dropped_post) > 0) {
    warning(sprintf(
      "did_honest_sensitivity: trimmed event study to pre=%d, post=%d. Dropped pre event times: [%s]; dropped post: [%s]. Override via max_pre_periods / max_post_periods.",
      ps$n_pre, ps$n_post,
      paste(ps$dropped_pre, collapse = ", "),
      paste(ps$dropped_post, collapse = ", ")),
      call. = FALSE)
  }

  # Real warning() call so run_with_capture() forwards this to the tool's
  # `warnings` output.
  if (isTRUE(es$sigma_is_diagonal_fallback)) {
    warning(sprintf(
      "Input event study sigma is diagonal-fallback (reason: %s). HonestDiD results ignore off-diagonal covariance and may be misleading.",
      es$fallback_reason %||% "unknown"), call. = FALSE)
  }

  tgt <- resolve_target_l_vec(ps, params$target, params$l_vec)
  spec <- honest_grid(ps, method, params, tgt$l_vec)
  robust <- as.data.frame(spec$run(spec$grid))
  m_col <- spec$m_col
  if (any(!is.finite(robust$lb) | !is.finite(robust$ub))) {
    warning("did_honest_sensitivity: HonestDiD returned a non-finite robust CI for at least one ",
            m_col, " (the ARP test-inversion grid did not bracket the CI). Those values are ",
            "treated as not excluding zero.", call. = FALSE)
  }

  original <- HonestDiD::constructOriginalCS(
    betahat = ps$betahat, sigma = ps$sigma,
    numPrePeriods = ps$n_pre, numPostPeriods = ps$n_post,
    l_vec = tgt$l_vec
  )
  original <- list(lb = as.numeric(original$lb), ub = as.numeric(original$ub),
                   method = as.character(original$method), Delta = NA)
  significant_original <- isTRUE(ci_excludes_zero(original$lb, original$ub))

  bd <- find_breakdown_M(robust, m_col = m_col,
                         significant_original = significant_original)
  refinement <- NULL
  refine <- isTRUE(params$refine_breakdown %||% TRUE)
  if (refine && !bd$breakdown_censored && is.finite(bd$last_excluding_M) &&
      is.finite(bd$first_covering_M)) {
    eval_ci <- function(m) {
      r <- spec$run(m)
      c(as.numeric(r$lb[1]), as.numeric(r$ub[1]))
    }
    refinement <- refine_breakdown(eval_ci, bd$last_excluding_M, bd$first_covering_M)
    bd$breakdown_M <- refinement$breakdown_M
  }

  list(
    robust       = robust,
    original     = original,
    breakdown_M  = bd$breakdown_M,
    breakdown_censored   = bd$breakdown_censored,
    significant_original = significant_original,
    breakdown_refinement = refinement$points,
    target       = tgt$target,
    target_label = tgt$target_label,
    l_vec        = tgt$l_vec,
    m_col        = m_col,
    method       = method,
    ps           = ps
  )
}
