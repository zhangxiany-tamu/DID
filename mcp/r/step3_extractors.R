# ## Contents
# - [Helper: drop rows with unusable SE](#helper-drop-rows-with-unusable-se)
# - [CS: aggte(mp, type="dynamic")](#cs-aggtemp-typedynamic)
# - [fixest: sunab (SA) or did2s](#fixest-sunab-sa-or-did2s)
# - [BJS: as.data.frame(res) has term/estimate/std.error](#bjs-asdataframeres-has-termestimatestderror)
# - [Roth-Sant'Anna: eventstudy slot](#roth-santanna-eventstudy-slot)
#
# ============================================================================
# did-mcp — Step 3 event-study extractors
# ============================================================================
# S3 dispatch: given a stored estimator R object (MP, fixest,
# did_imputation_result, staggered_combined), return a canonical
# list(betahat, sigma, tVec, sigma_is_diagonal_fallback, fallback_reason)
# that Phase 4 tools (HonestDiD, pretrends) can consume directly.
#
# `sigma_is_diagonal_fallback` is TRUE whenever sigma is diag(se^2) rather
# than the true event-time VCOV. Downstream HonestDiD/pretrends consumers
# MUST treat that as "ignore off-diagonal covariance." `fallback_reason`
# explains WHY the fallback happened:
#   "se_only"                   — estimator never exposes a full VCOV
#   "sunab_beta_vcv_unavailable"— HonestDiD helper absent / dim-mismatched
#   NA                          — sigma is the real VCOV, no fallback
#
# Event times whose SE is missing / infinite / non-positive would otherwise
# put 0 on the sigma diagonal and silently make the matrix singular — Phase
# 4 methods that invert sigma would then hard-fail. We drop those rows from
# betahat/sigma/tVec and surface a warning, so the returned event study is
# smaller but always usable.
# ============================================================================

extract_event_study <- function(obj, ...) UseMethod("extract_event_study")

extract_event_study.default <- function(obj, ...) {
  stop(sprintf("extract_event_study: no method for class '%s'",
               paste(class(obj), collapse = "/")), call. = FALSE)
}

# ## Helper: drop rows with unusable SE
# Returns list(betahat, tVec, se, dropped_tVec). If all rows are dropped, stops
# with a clear error — there is no meaningful event study to surface.

drop_missing_se_rows <- function(tVec, betahat, se, context) {
  bad <- is.na(se) | !is.finite(se) | se <= 0
  if (any(bad)) {
    warning(sprintf(
      "%s: dropping %d event time(s) with missing/non-positive SE: %s",
      context, sum(bad), paste(tVec[bad], collapse = ", ")),
      call. = FALSE)
  }
  keep <- !bad
  if (!any(keep)) {
    stop(sprintf("%s: every event time has missing SE; no usable event study.",
                 context), call. = FALSE)
  }
  list(
    tVec    = tVec[keep],
    betahat = betahat[keep],
    se      = se[keep],
    keep    = keep,
    dropped = tVec[!keep]
  )
}

# ## CS: aggte(mp, type="dynamic")
# aggte() exposes no covariance matrix, so build it from the influence
# function: V = crossprod(IF) / n^2, where IF is the n_units x n_event_times
# matrix `dynamic.inf.func.e`. When the clustering variable is coarser than the
# unit, IF rows are summed within each cluster first. Under a universal base
# period the reference period (e = -1 - anticipation) has an identically zero
# influence function and is excluded from betahat/sigma/tVec, which is what
# pretrends and HonestDiD expect. No bootstrap is run here (bstrap = FALSE), so
# extraction is deterministic and does not consume RNG state.

# Clustering follows did::mboot: IF rows are averaged within each cluster and
# V = crossprod(cluster means) / G^2 (G = number of clusters).
cs_if_covariance <- function(inf_func, cluster_vector = NULL) {
  n_units <- nrow(inf_func)
  use_cluster <- !is.null(cluster_vector) && length(cluster_vector) == n_units &&
    length(unique(cluster_vector)) < n_units
  if (!use_cluster) {
    return(list(V = crossprod(inf_func) / n_units^2, source = "influence_function"))
  }
  sums <- rowsum(inf_func, group = cluster_vector, reorder = TRUE)
  n_c <- as.numeric(table(factor(cluster_vector, levels = rownames(sums))))
  means <- sums / n_c
  list(V = crossprod(means) / nrow(means)^2, source = "influence_function_clustered")
}

# did honours a non-unit cluster variable only with the multiplier bootstrap.
# Returns the cluster vector to use (NULL = unit level) and whether a cluster
# variable was requested but ignored.
cs_cluster_info <- function(mp) {
  cv <- mp$DIDparams$cluster_vector
  requested <- !is.null(cv) && length(cv) > 0 && length(unique(cv)) < length(cv)
  applied <- requested && isTRUE(mp$DIDparams$bstrap)
  list(cluster_vector = if (applied) cv else NULL,
       requested = requested, applied = applied)
}

extract_event_study.MP <- function(obj, ...) {
  if (!requireNamespace("did", quietly = TRUE)) {
    stop("extract_event_study.MP needs `did`.", call. = FALSE)
  }
  agg <- suppressWarnings(did::aggte(obj, type = "dynamic", bstrap = FALSE, cband = FALSE))
  tVec    <- as.integer(agg$egt)
  betahat <- as.numeric(agg$att.egt)
  inf_func <- agg$inf.function$dynamic.inf.func.e
  base_period <- as.character(obj$DIDparams$base_period %||% "universal")
  anticipation <- as.integer(obj$DIDparams$anticipation %||% 0L)
  ref_meta <- list(
    reference_period = if (identical(base_period, "universal")) -1L - anticipation else -1L,
    estimator = "cs", base_period = base_period)

  if (is.null(inf_func) || !is.matrix(inf_func) || ncol(inf_func) != length(tVec)) {
    # Degraded path: no influence function available, only SEs.
    se <- as.numeric(agg$se.egt)
    cleaned <- drop_missing_se_rows(tVec, betahat, se, "extract_event_study.MP")
    return(c(list(
      betahat = cleaned$betahat, sigma = diag(cleaned$se ^ 2, nrow = length(cleaned$se)),
      tVec = cleaned$tVec, sigma_is_diagonal_fallback = TRUE,
      fallback_reason = "se_only", vcov_source = "diag_se",
      reference_period_dropped = integer()
    ), ref_meta))
  }

  cl_info <- cs_cluster_info(obj)
  cov_info <- cs_if_covariance(inf_func, cl_info$cluster_vector)
  if (cl_info$requested && !cl_info$applied) {
    cov_info$source <- "influence_function_unit_level"
  }
  V <- cov_info$V
  se <- sqrt(diag(V))

  reference_e <- if (identical(base_period, "universal")) ref_meta$reference_period else NA_integer_
  is_reference <- !is.na(reference_e) & tVec == reference_e & se == 0
  usable <- !is_reference
  tVec <- tVec[usable]; betahat <- betahat[usable]
  V <- V[usable, usable, drop = FALSE]; se <- se[usable]

  cleaned <- drop_missing_se_rows(tVec, betahat, se, "extract_event_study.MP")
  c(list(
    betahat = cleaned$betahat,
    sigma   = V[cleaned$keep, cleaned$keep, drop = FALSE],
    tVec    = cleaned$tVec,
    sigma_is_diagonal_fallback = FALSE,
    fallback_reason = NA_character_,
    vcov_source = cov_info$source,
    reference_period_dropped = if (any(is_reference)) as.integer(reference_e) else integer()
  ), ref_meta)
}

# ## fixest: sunab (SA) or did2s
extract_event_study.fixest <- function(obj, ...) {
  # coef names carry the event time ("year::-4" for sunab, ".did2s_rel::-4"
  # for did2s). The shared helper matches did2s covariance by coefficient
  # names and uses the sunab-specific helper for SA.
  coefs <- stats::coef(obj)
  nms <- names(coefs)
  tVec_all <- parse_event_times(nms)
  keep <- !is.na(tVec_all)
  coefs <- coefs[keep]
  tVec <- tVec_all[keep]

  vcov_info <- extract_sunab_vcov(obj, length(coefs), nms[keep])
  if (isTRUE(vcov_info$is_fallback) &&
      identical(vcov_info$reason, "sunab_beta_vcv_unavailable")) {
    warning(sprintf("extract_event_study.fixest: %s", vcov_info$message),
            call. = FALSE)
  }

  # Screen unusable variances without discarding covariance among kept rows.
  sigma <- vcov_info$V
  betahat <- as.numeric(coefs)
  if (isTRUE(vcov_info$is_fallback) || is_did2s_fixest_model(obj)) {
    se <- suppressWarnings(sqrt(diag(sigma)))
    cleaned <- drop_missing_se_rows(tVec, betahat, se,
                                    "extract_event_study.fixest")
    tVec    <- cleaned$tVec
    betahat <- cleaned$betahat
    sigma   <- sigma[cleaned$keep, cleaned$keep, drop = FALSE]
  }

  est_name <- if (is_did2s_fixest_model(obj)) "did2s" else "sa"
  caveat <- pre_period_caveat(est_name)
  if (length(caveat) > 0) warning(caveat, call. = FALSE)
  list(
    betahat = betahat, sigma = sigma, tVec = tVec,
    reference_period = -1L, estimator = est_name, base_period = NA_character_,
    sigma_is_diagonal_fallback = isTRUE(vcov_info$is_fallback),
    fallback_reason = vcov_info$reason,
    vcov_source = if (isTRUE(vcov_info$is_fallback)) "diag_se"
                  else if (is_did2s_fixest_model(obj)) "did2s_gmm" else "sunab_beta_vcv",
    reference_period_dropped = integer()
  )
}

# ## BJS: as.data.frame(res) has term/estimate/std.error
extract_event_study.did_imputation_result <- function(obj, ...) {
  dfr <- as.data.frame(obj)
  term <- as.character(dfr$term)
  et <- parse_event_times(term)
  ok <- !is.na(et)
  tVec    <- et[ok]
  betahat <- as.numeric(dfr$estimate[ok])
  se      <- as.numeric(dfr$std.error[ok])
  cleaned <- drop_missing_se_rows(tVec, betahat, se,
                                  "extract_event_study.did_imputation_result")

  list(
    betahat = cleaned$betahat,
    sigma   = diag(cleaned$se ^ 2, nrow = length(cleaned$se)),
    tVec    = cleaned$tVec,
    sigma_is_diagonal_fallback = TRUE,
    fallback_reason = "se_only",
    vcov_source = "diag_se",
    reference_period_dropped = integer(),
    reference_period = -1L, estimator = "bjs", base_period = NA_character_
  )
}

# ## Roth-Sant'Anna: eventstudy slot
extract_event_study.staggered_combined <- function(obj, ...) {
  es <- obj$eventstudy
  if (is.null(es)) {
    stop("extract_event_study: staggered estimate has no event-study slot",
         call. = FALSE)
  }
  warning(pre_period_caveat("staggered"), call. = FALSE)
  tVec    <- as.integer(es$eventTime)
  betahat <- as.numeric(es$estimate)
  se      <- as.numeric(es$se)
  cleaned <- drop_missing_se_rows(tVec, betahat, se,
                                  "extract_event_study.staggered_combined")

  list(
    betahat = cleaned$betahat,
    sigma   = diag(cleaned$se ^ 2, nrow = length(cleaned$se)),
    tVec    = cleaned$tVec,
    sigma_is_diagonal_fallback = TRUE,
    fallback_reason = "se_only",
    vcov_source = "diag_se",
    reference_period_dropped = integer(),
    reference_period = -1L, estimator = "staggered", base_period = NA_character_
  )
}
