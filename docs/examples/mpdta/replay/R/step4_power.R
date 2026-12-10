# ============================================================================
# did-mcp — Step 4: did_power_analysis
# ============================================================================
# Wraps pretrends::slope_for_power and (optionally) pretrends::pretrends.
#
# slope_for_power answers "what linear pre-trend slope would we detect with
# power P?". It is the primary Step 4 diagnostic: a near-zero pre-trend F-test
# is only meaningful if power against non-trivial slopes is adequate. Given a
# Phase-3 event_study handle (betahat, sigma, tVec), this tool returns the
# slope for each requested targetPower plus optional pretrends() output when
# deltatrue is supplied.
#
# Each detectable slope also carries the bias it would imply for the target
# parameter if the trend continued after treatment: slope x the target-weighted
# distance of the post periods from the reference, in outcome units, and that
# bias as a share of the target's estimate. The target is resolved as in
# did_honest_sensitivity (overall_att when the composition is known).
# ============================================================================

# The reference (omitted) event time recorded with the event-study handle is
# the default; -1 only for handles without one. A different caller value is
# honoured with a warning.
resolve_reference_period <- function(es, requested, tool) {
  if (identical(es$base_period, "varying")) {
    stop(sprintf(
      "%s: this event study comes from CS with base_period = \"varying\", whose pre-period coefficients are not measured against one common reference period. Re-run did_estimate with base_period = \"universal\" and extract the event study again.",
      tool), call. = FALSE)
  }
  handle_ref <- if (is.null(es$reference_period)) NULL else as.integer(es$reference_period)
  if (is.null(requested)) return(handle_ref %||% -1L)
  requested <- as.integer(requested)
  if (!is.null(handle_ref) && requested != handle_ref) {
    warning(sprintf(
      "%s: reference_period = %d differs from the event study's reference period (%d); using %d as requested.",
      tool, requested, handle_ref, requested), call. = FALSE)
  }
  requested
}

# Warn when the retained event times have gaps other than the omitted reference.
warn_if_noncontiguous <- function(tVec, reference_period, tool) {
  tVec <- sort(as.integer(tVec))
  if (length(tVec) < 2L) return(invisible(NULL))
  expected <- setdiff(seq.int(min(tVec), max(tVec)), reference_period)
  if (!identical(tVec, as.integer(expected))) {
    warning(sprintf(
      "%s: retained event times (%s) are not contiguous apart from the reference period %d; the smoothness / relative-magnitude restrictions assume consecutive periods.",
      tool, paste(tVec, collapse = ", "), as.integer(reference_period)), call. = FALSE)
  }
  invisible(NULL)
}

run_power_analysis <- function(es, params) {
  if (!requireNamespace("pretrends", quietly = TRUE)) {
    stop("did_power_analysis requires the `pretrends` package. Run mcp/r/install_packages.R.",
         call. = FALSE)
  }

  reference_period <- resolve_reference_period(es, params$reference_period,
                                               "did_power_analysis")
  target_powers    <- as.numeric(params$target_powers %||% c(0.5, 0.8))

  tVec    <- as.integer(es$tVec)
  betahat <- as.numeric(es$betahat)
  sigma   <- as.matrix(es$sigma)

  # pretrends expects tVec without the reference period (matches our extractor
  # convention) but with referencePeriod supplied explicitly.
  if (reference_period %in% tVec) {
    keep <- tVec != reference_period
    tVec <- tVec[keep]
    betahat <- betahat[keep]
    sigma <- sigma[keep, keep, drop = FALSE]
  }

  ord <- order(tVec)
  tVec <- tVec[ord]
  betahat <- betahat[ord]
  sigma <- sigma[ord, ord, drop = FALSE]
  warn_if_noncontiguous(tVec, reference_period, "did_power_analysis")

  # Use real warning() calls — run_with_capture() in bridge.R collects them
  # into RpcResponse.warnings, which the TS tool surfaces as `warnings` in the
  # tool result. An internal warnings_vec would be dropped by the dispatcher.
  if (isTRUE(es$sigma_is_diagonal_fallback)) {
    warning(sprintf(
      "Input event study sigma is diagonal-fallback (reason: %s). Power calculations ignore off-diagonal covariance and may be miscalibrated.",
      es$fallback_reason %||% "unknown"), call. = FALSE)
  }

  # The hypothesized linear trend in pretrends is slope * (t - referencePeriod)
  # (so it is zero at the reference period). `deltatrue` supplied by callers
  # must follow the same definition, and referencePeriod is always passed
  # explicitly (pretrends' default is 0, which shifts the trend).
  # NOTE: current pretrends::slope_for_power has signature
  #   slope_for_power(sigma, targetPower, tVec, referencePeriod, prePeriodIndices)
  # and does NOT accept `alpha` (contrary to some older docs). Don't pass it.
  tgt <- power_target(tVec, betahat, reference_period, params, es$event_composition,
                      es$observed_post_event_times)
  slopes <- vector("list", length(target_powers))
  for (i in seq_along(target_powers)) {
    tp <- target_powers[i]
    s <- tryCatch(
      pretrends::slope_for_power(
        sigma           = sigma,
        targetPower     = tp,
        tVec            = tVec,
        referencePeriod = reference_period
      ),
      error = function(e) {
        warning(sprintf("slope_for_power failed at power=%.2f: %s",
                        tp, conditionMessage(e)), call. = FALSE)
        NA_real_
      }
    )
    slopes[[i]] <- c(list(target_power = tp, slope = as.numeric(s)),
                     implied_bias(as.numeric(s), tgt))
  }

  pretrends_result <- NULL
  if (!is.null(params$deltatrue)) {
    deltatrue <- as.numeric(params$deltatrue)
    if (length(deltatrue) != length(tVec)) {
      warning(sprintf(
        "deltatrue length (%d) != tVec length (%d); pretrends() skipped.",
        length(deltatrue), length(tVec)), call. = FALSE)
    } else {
      pt <- tryCatch(
        pretrends::pretrends(
          betahat         = betahat,
          sigma           = sigma,
          tVec            = tVec,
          referencePeriod = reference_period,
          deltatrue       = deltatrue
        ),
        error = function(e) {
          warning(sprintf("pretrends() failed: %s", conditionMessage(e)),
                  call. = FALSE)
          NULL
        }
      )
      if (!is.null(pt)) {
        df_power <- if (!is.null(pt$df_power)) as.data.frame(pt$df_power) else data.frame()
        pretrends_result <- list(
          df_power  = df_power,
          deltatrue = as.list(as.numeric(deltatrue))
        )
      }
    }
  }

  list(
    detectable_slopes = slopes,
    pretrends         = pretrends_result,
    reference_period  = reference_period,
    tVec              = as.integer(tVec),
    target            = if (is.null(tgt)) NULL else tgt[c("target", "target_label", "l_vec", "estimate")],
    notes             = if (is.null(tgt)) list() else tgt$notes
  )
}

# The target the implied bias refers to (NULL when no post period e >= 0 exists).
# `per_unit_slope` is the target-weighted distance of the post periods from the
# reference: a trend of slope s biases the target by s * per_unit_slope.
# `all_post_times`: the post event times the estimate's sample observes.
power_target <- function(tVec, betahat, reference_period, params, composition,
                         all_post_times = NULL) {
  post_idx <- which(tVec > reference_period)
  if (!any(tVec[post_idx] >= 0)) return(NULL)
  ps <- list(tVec = tVec, post_idx = post_idx, n_post_raw = length(post_idx),
             dropped_post = integer())
  tgt <- resolve_target_l_vec(ps, params[["target"]], NULL, composition, "did_power_analysis",
                              all_post_times = all_post_times)
  c(tgt, list(estimate = sum(tgt$l_vec * betahat[post_idx]),
              per_unit_slope = sum(tgt$l_vec * (tVec[post_idx] - reference_period))))
}

implied_bias <- function(slope, tgt) {
  if (is.null(tgt) || !is.finite(slope)) return(list(implied_bias = NA_real_, bias_ratio = NA_real_))
  bias <- slope * tgt$per_unit_slope
  ratio <- if (is.finite(tgt$estimate) && tgt$estimate != 0) abs(bias) / abs(tgt$estimate) else NA_real_
  list(implied_bias = bias, bias_ratio = ratio)
}
