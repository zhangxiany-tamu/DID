# ============================================================================
# did-mcp — Step 3 estimator wrappers
# ============================================================================
# One wrapper per estimator, each returning list(r_object = <raw>, std = <env>)
# where <env> is the standardized JSON envelope built via step3_common.R. The
# dispatch layer stores the raw R object under a handle and surfaces <env> as
# the tool result. Never-treated recoding happens here per estimator. All five
# wrappers error early with a helpful message when the required package is
# absent; users are pointed at mcp/r/install_packages.R.
# ============================================================================

# ---- CS: did::att_gt + aggte ------------------------------------------------

CS_BASE_PERIODS <- c("universal", "varying")

cs_window_args <- function(params) {
  args <- list()
  if (!is.null(params$min_e)) args$min_e <- as.integer(params$min_e)
  if (!is.null(params$max_e)) args$max_e <- as.integer(params$max_e)
  args
}

# The last-treated cohort when the panel has no never-treated units as did
# sees them (G = 0, NA, Inf, or first treated after the last period), else
# NULL. Under either control_group, did then keeps that cohort as the
# comparison group, does not estimate it, and drops the periods from its
# treatment (less anticipation) on; with control_group = "nevertreated" it is
# the only comparison group.
cs_last_cohort_control <- function(df, time_var, treat_timing_var) {
  g <- suppressWarnings(as.numeric(df[[treat_timing_var]]))
  last_period <- suppressWarnings(max(as.numeric(df[[time_var]]), na.rm = TRUE))
  never <- never_treated_rows(df, treat_timing_var) | (!is.na(g) & g > last_period)
  if (any(never) || !any(!is.na(g))) return(NULL)
  max(g, na.rm = TRUE)
}

# The comparison group cs used: "last_treated_cohort" (as for sa) when
# control_group = "nevertreated" found no never-treated units.
cs_comparison_group <- function(control_group, control_cohort) {
  if (identical(control_group, "nevertreated") && !is.null(control_cohort)) "last_treated_cohort"
  else control_group
}

# Why did::att_gt left cohorts out. Without never-treated units the last
# cohort is the comparison group (`control_cohort`); it drops cohorts first
# treated within the anticipation window after the first period, which have no
# untreated, unanticipated period (did >= 2.5.0 also drops their units); it
# treats cohorts first treated after the last period as never treated; other
# cohorts it leaves out are usually single-unit cohorts.
cs_dropped_cohort_notes <- function(dropped, first_period, last_period, anticipation,
                                    control_cohort = NULL) {
  if (length(dropped) == 0) return(character())
  g <- suppressWarnings(as.numeric(dropped))
  notes <- character()
  if (!is.null(control_cohort) && any(g %in% control_cohort)) {
    notes <- sprintf(paste("No never-treated units: did::att_gt used cohort %s, the last treated,",
                           "as the comparison group and dropped the periods from %s on."),
                     format(control_cohort), format(control_cohort - anticipation))
    dropped <- dropped[!g %in% control_cohort]
    g <- g[!g %in% control_cohort]
  }
  known <- !is.na(g) & is.finite(first_period) & is.finite(last_period)
  early <- known & g <= first_period + anticipation
  late <- known & !early & g > last_period
  if (any(early)) {
    cohorts <- paste(dropped[early], collapse = ", ")
    notes <- c(notes, if (anticipation > 0) {
      sprintf(paste("did::att_gt dropped cohort(s) %s: first treated by period %s, inside the",
                    "%d-period anticipation window after the first period, so no untreated,",
                    "unanticipated period is observed."),
              cohorts, format(first_period + anticipation), anticipation)
    } else {
      sprintf(paste("did::att_gt dropped cohort(s) %s: first treated at or before the first",
                    "period, so no untreated period is observed."), cohorts)
    })
  }
  if (any(late)) {
    notes <- c(notes, sprintf(paste("did::att_gt used cohort(s) %s as never treated: first",
                                    "treated after the last period (%s)."),
                              paste(dropped[late], collapse = ", "), format(last_period)))
  }
  if (any(!early & !late)) {
    notes <- c(notes, sprintf("did::att_gt silently dropped cohort(s): %s (likely single-unit cohorts).",
                              paste(dropped[!early & !late], collapse = ", ")))
  }
  notes
}

# The rows did::att_gt used, from the data it keeps (DIDparams$data in did 2.3
# and 2.5). It drops rows with missing values (did >= 2.5 also non-finite ones),
# the periods it cannot use (without never-treated units, those from the last
# cohort's treatment on) and units not observed in every remaining period.
# Cohorts it did not estimate (the last cohort when it serves as the control,
# cohorts treated too early or after the last period) count as untreated.
# Returns `df` unchanged when the fit keeps no data.
CS_SAMPLE_NOTE <- paste("it leaves out units not observed in every period it uses (after dropping",
                        "rows with missing values) and cohorts it cannot estimate.")
cs_sample <- function(df, mp, id_var, time_var, treat_timing_var) {
  used <- mp$DIDparams$data
  if (!is.data.frame(used) || !all(c(id_var, time_var) %in% names(used))) return(df)
  out <- df[rows_in_sample(df, used, id_var, time_var), , drop = FALSE]
  g <- suppressWarnings(as.numeric(out[[treat_timing_var]]))
  out[[treat_timing_var]][!is.na(g) & !(g %in% as.numeric(mp$group))] <- NA
  out
}

cs_vcov_source <- function(info) {
  if (info$applied) "influence_function_clustered"
  else if (info$requested) "influence_function_unit_level"
  else "influence_function"
}

est_cs <- function(df, schema, params, handle_id) {
  if (!requireNamespace("did", quietly = TRUE)) {
    stop("CS estimator requires `did` package. Run mcp/r/install_packages.R.", call. = FALSE)
  }

  id_var           <- schema$id_var
  time_var         <- schema$time_var
  treat_timing_var <- schema$treat_timing_var
  outcome_var      <- params$outcome_var
  df <- encode_unit_ids(df, id_var)
  input_df <- df
  control_cohort <- cs_last_cohort_control(input_df, time_var, treat_timing_var)

  cluster_var <- params$cluster_var
  if (is.null(cluster_var) || !nzchar(cluster_var)) cluster_var <- id_var

  # Snapshot cohort sizes before coercion so the metadata reflects the real
  # cohort structure, not the recoded sentinel.
  cohort_sizes <- summarize_cohort_sizes(df, treat_timing_var, id_var)
  df <- coerce_never_treated_for_estimator(df, treat_timing_var, "cs")
  # did 2.3.0 writes its never-treated sentinel into the gname column in place;
  # an integer column turns that into NA and silently drops the never-treated.
  df[[treat_timing_var]] <- as.numeric(df[[treat_timing_var]])

  xformla <- if (length(params$xformla_vars) > 0) {
    stats::as.formula(paste("~", paste(params$xformla_vars, collapse = " + ")))
  } else {
    stats::as.formula("~1")
  }

  control_group <- params$control_group %||% "notyettreated"
  if (!control_group %in% c("nevertreated", "notyettreated")) {
    stop(sprintf("CS: control_group must be nevertreated or notyettreated (got '%s')", control_group),
         call. = FALSE)
  }

  base_period <- params$base_period %||% "universal"
  if (!base_period %in% CS_BASE_PERIODS) {
    stop(sprintf("CS: base_period must be universal or varying (got '%s')", base_period),
         call. = FALSE)
  }
  seed <- resolve_seed(params)

  anticipation <- if (is.null(params$anticipation)) 0L else as.integer(params$anticipation)
  bstrap       <- if (is.null(params$bstrap))       TRUE else isTRUE(params$bstrap)
  cband        <- if (is.null(params$cband))        TRUE else isTRUE(params$cband)

  att_args <- list(
    yname         = outcome_var,
    tname         = time_var,
    idname        = id_var,
    gname         = treat_timing_var,
    data          = df,
    control_group = control_group,
    xformla       = xformla,
    anticipation  = anticipation,
    bstrap        = bstrap,
    cband         = cband,
    clustervars   = cluster_var,
    base_period   = base_period
  )
  if (!is.null(params$est_method) && nzchar(params$est_method)) {
    att_args$est_method <- params$est_method
  }
  if (!is.null(params$weights_var) && nzchar(params$weights_var)) {
    att_args$weightsname <- params$weights_var
  }

  # One seeded block covers every random step (multiplier bootstrap in att_gt
  # and in both aggte calls); the caller's RNG state is restored afterwards.
  fit <- with_seed(seed, {
    mp <- do.call(did::att_gt, att_args)
    if (length(mp$group) == 0) list(mp = mp) else {
      list(mp = mp,
           simple = do.call(did::aggte, list(mp, type = "simple")),
           dynamic = do.call(did::aggte, c(list(mp, type = "dynamic"),
                                           cs_window_args(params))))
    }
  })
  mp <- fit$mp
  if (length(mp$group) == 0) {
    stop("CS: no valid (g, t) groups. Check never-treated coding and treatment timing.",
         call. = FALSE)
  }

  agg_simple <- fit$simple
  agg_dyn    <- fit$dynamic

  # Uniform (sup-t) bands need the multiplier bootstrap; otherwise pointwise.
  crit_uniform <- agg_dyn$crit.val.egt
  uniform_band <- isTRUE(bstrap) && isTRUE(cband) &&
    length(crit_uniform) == 1L && is.finite(crit_uniform) && crit_uniform > 0
  ci_type <- if (uniform_band) "uniform" else "pointwise"

  overall <- make_overall(agg_simple$overall.att, agg_simple$overall.se)
  reference_e <- if (identical(base_period, "universal")) -1L - anticipation else integer()
  event_study <- make_event_rows(
    agg_dyn$egt, agg_dyn$att.egt, agg_dyn$se.egt,
    crit = if (uniform_band) crit_uniform else NULL, reference = reference_e)

  # Store the MP object under the handle so did_extract_event_study can find it.
  store_object(handle_id, mp)

  # did estimates on part of the panel; the metadata describes those rows.
  analysis_df <- cs_sample(input_df, mp, id_var, time_var, treat_timing_var)
  n_used_units <- length(unique(analysis_df[[id_var]]))

  n_cohorts <- length(cohort_sizes)

  # Which cohorts did did::att_gt actually USE? Anything missing was dropped
  # (see cs_dropped_cohort_notes for why).
  used_cohorts <- as.character(sort(unique(mp$group)))
  dropped_cohorts <- setdiff(names(cohort_sizes), used_cohorts)

  small_cohorts <- flag_small_cohorts(cohort_sizes, threshold = 2L)

  # Whether did clustered above the unit depends on its version (cs_cluster_info).
  cluster_info <- cs_cluster_info(mp, n_rows = NROW(mp$inffunc))
  reliability_notes <- as.character(cs_cluster_note(cluster_info))
  periods <- suppressWarnings(range(as.numeric(df[[time_var]]), na.rm = TRUE))
  reliability_notes <- c(reliability_notes, cs_dropped_cohort_notes(
    dropped_cohorts, first_period = periods[1], last_period = periods[2], anticipation,
    control_cohort))
  if (length(small_cohorts) > 0) {
    reliability_notes <- c(reliability_notes,
      sprintf("Small cohort(s) (< 2 units) present: %s — estimates for these cohorts are unreliable.",
              paste(vapply(small_cohorts, function(x) x$cohort, character(1)), collapse = ", ")))
  }

  metadata <- list(
    estimator           = "cs",
    n_obs               = nrow(analysis_df),
    n_units             = n_used_units,
    n_cohorts           = n_cohorts,
    control_group       = cs_comparison_group(control_group, control_cohort),
    # First period dropped when the last-treated cohort is the comparison group.
    control_cutoff_period = if (!is.null(control_cohort)) control_cohort - anticipation,
    cohort_sizes        = cohort_sizes,
    small_cohorts       = small_cohorts,
    dropped_cohorts     = as.list(dropped_cohorts),
    # FALSE only when a coarser cluster variable was requested but not applied.
    clustering_applied  = cluster_info$applied || !cluster_info$requested,
    base_period         = base_period,
    reference_period    = if (length(reference_e) > 0) reference_e else NA_integer_,
    seed_used           = seed,
    ci_type             = ci_type,
    vcov_source         = cs_vcov_source(cluster_info),
    covariate_treatment = covariate_treatment(
      if (length(params$xformla_vars) > 0) "doubly_robust_xformla" else "none",
      note = if (length(params$xformla_vars) > 0)
        "covariates enter the CS outcome-regression / propensity models (doubly robust)" else NULL),
    reliability_notes   = as.list(reliability_notes),
    warnings            = as.list(sample_units_warning(
      "CS: did", n_used_units, length(unique(input_df[[id_var]])), CS_SAMPLE_NOTE))
  )

  list(
    r_object    = mp,
    rClass      = "MP",
    std         = envelope(handle_id, overall, event_study, metadata),
    analysis_df = analysis_df
  )
}

# ---- SA: fixest::feols + sunab ---------------------------------------------

est_sa <- function(df, schema, params, handle_id) {
  if (!requireNamespace("fixest", quietly = TRUE)) {
    stop("SA estimator requires `fixest` package. Run mcp/r/install_packages.R.", call. = FALSE)
  }

  id_var           <- schema$id_var
  time_var         <- schema$time_var
  treat_timing_var <- schema$treat_timing_var
  outcome_var      <- params$outcome_var

  df <- encode_unit_ids(df, id_var)
  cohort_sizes <- summarize_cohort_sizes(df, treat_timing_var, id_var)
  has_never_treated <- any(never_treated_rows(df, treat_timing_var))
  df <- coerce_never_treated_for_estimator(df, treat_timing_var, "sa")

  # Without never-treated units sunab has no clean control: use the
  # last-treated cohort (Sun & Abraham 2021) before it is treated.
  sa_control <- list(group = "nevertreated", cutoff = NULL, note = character())
  if (!has_never_treated) {
    cohorts <- sort(unique(df[[treat_timing_var]][is.finite(df[[treat_timing_var]])]))
    if (length(cohorts) < 2L) {
      stop("SA: without never-treated units at least two treatment cohorts are required (the last-treated cohort serves as the control).",
           call. = FALSE)
    }
    last_cohort <- max(cohorts)
    df <- df[df[[time_var]] < last_cohort, , drop = FALSE]
    df[[treat_timing_var]][df[[treat_timing_var]] == last_cohort] <- Inf
    sa_control <- list(group = "last_treated_cohort", cutoff = last_cohort, note = sprintf(
      "SA: no never-treated units; the last-treated cohort (%s) is the control group and periods >= %s were dropped (Sun & Abraham 2021).",
      format(last_cohort), format(last_cohort)))
  }

  cluster_var <- params$cluster_var
  if (is.null(cluster_var) || !nzchar(cluster_var)) cluster_var <- id_var

  # Build formula: y ~ sunab(g, t) [+ x1 + x2] | id + t
  # sunab is not in fixest's exported namespace in recent versions, but feols's
  # formula parser resolves it internally via getNamespace("fixest").
  rhs_sunab <- sprintf("sunab(%s, %s)", treat_timing_var, time_var)
  cov_terms <- covariate_terms(df, id_var, time_var, params$xformla_vars)
  rhs <- paste(c(rhs_sunab, cov_terms$terms), collapse = " + ")
  fe <- sprintf("%s + %s", id_var, time_var)
  fml <- stats::as.formula(sprintf("%s ~ %s | %s", outcome_var, rhs, fe))
  cluster_fml <- stats::as.formula(paste("~", cluster_var))

  feols_args <- list(fml = fml, data = df, cluster = cluster_fml)
  if (!is.null(params$weights_var) && nzchar(params$weights_var)) {
    feols_args$weights <- stats::as.formula(paste("~", params$weights_var))
  }

  model <- do.call(fixest::feols, feols_args)
  # The rows feols used: after the control-cohort window and its NA removal.
  analysis_df <- df[fixest::obs(model), , drop = FALSE]

  warnings_vec <- c(sa_control$note, collinearity_warning(model, "SA"))

  # Event-time coefs: coef(m) and fixest::se(m) are both length-K vectors
  # aggregated to event-time (names like "year::-4", "year::0"). The raw vcov(m)
  # is (K+cohort-terms) × same — mismatched. Use sunab_beta_vcv() when we need
  # a matched event-time VCOV (for the overall SE and for the extractor).
  coefs <- stats::coef(model)
  se_vec <- fixest::se(model)

  nms <- names(coefs)
  event_time_full <- parse_event_times(nms)
  keep <- !is.na(event_time_full)
  coefs <- coefs[keep]; se_vec <- se_vec[keep]
  event_time_full <- event_time_full[keep]

  # Matched event-time VCOV via shared extract_sunab_vcov (step3_common.R).
  # That helper centralizes the HonestDiD:::sunab_beta_vcv private-function
  # dependency and its diag(se^2) fallback, and returns a structured record
  # so the warnings vector can surface the degradation to the caller.
  vcov_info <- extract_sunab_vcov(model, length(coefs))
  V_et <- vcov_info$V
  if (isTRUE(vcov_info$is_fallback)) {
    warnings_vec <- c(warnings_vec,
      sprintf("SA overall SE: %s", vcov_info$message))
  }

  mask <- trim_event_window(event_time_full, params$min_e, params$max_e)
  event_time <- event_time_full[mask]
  estimate   <- as.numeric(coefs[mask])
  se_trim    <- as.numeric(se_vec[mask])
  V_et_trim  <- V_et[mask, mask, drop = FALSE]

  # Overall ATT: summary(model, agg="att")$coeftable has a row named "ATT"
  # (older fixest) or "treated" (some variants). Select by row name rather
  # than position — indexing [1, ] would quietly return the wrong value if
  # summary() ever returns multiple rows or reorders them. Column names are
  # stable across fixest versions ("Estimate", "Std. Error").
  att <- NA_real_
  se_overall <- NA_real_
  agg_att <- tryCatch(summary(model, agg = "att"), error = function(e) NULL)
  if (!is.null(agg_att) && !is.null(agg_att$coeftable)) {
    ct <- agg_att$coeftable
    rn <- rownames(ct)
    cn <- colnames(ct)
    att_row <- if ("ATT" %in% rn) "ATT"
               else if (length(rn) == 1L) rn[1]
               else NULL
    est_col <- intersect(c("Estimate", "estimate"), cn)[1]
    se_col  <- intersect(c("Std. Error", "Std.Error", "std.error"), cn)[1]
    if (!is.null(att_row) && !is.na(est_col) && !is.na(se_col)) {
      att <- as.numeric(ct[att_row, est_col])
      se_overall <- as.numeric(ct[att_row, se_col])
    }
  }
  if (!is.finite(att)) {
    # Fallback: simple average of post-treatment event-time coefs, using the
    # trimmed VCOV for the overall SE.
    post_idx <- which(event_time >= 0)
    if (length(post_idx) > 0) {
      att <- mean(estimate[post_idx])
      V_post <- V_et_trim[post_idx, post_idx, drop = FALSE]
      se_overall <- sqrt(sum(V_post) / (length(post_idx) ^ 2))
    }
  }

  # PSD check on the TRIMMED event-time VCOV. The full VCOV may have a
  # marginally negative eigenvalue at a boundary event time the user
  # already excluded; warning on that would penalize users who narrowed
  # the window specifically to avoid those cells.
  vcov_check <- check_vcov_psd(V_et_trim)
  if (!isTRUE(vcov_check$psd)) {
    warnings_vec <- c(warnings_vec,
      sprintf("Non-PSD VCOV on trimmed event window (min eigenvalue %.2e).",
              vcov_check$min_eig))
  }

  overall <- make_overall(att, se_overall)
  event_study <- make_event_rows(event_time, estimate, se_trim)

  store_object(handle_id, model)

  small_cohorts <- flag_small_cohorts(cohort_sizes, threshold = 2L)
  reliability_notes <- character()
  if (!isTRUE(vcov_check$psd)) {
    reliability_notes <- c(reliability_notes,
      sprintf("VCOV not positive semi-definite (min eigenvalue %.2e); inference may be unreliable.",
              vcov_check$min_eig))
  }
  if (length(small_cohorts) > 0) {
    reliability_notes <- c(reliability_notes,
      sprintf("Small cohort(s) (< 2 units): %s — sunab coefficients for those cohorts will be rank-deficient.",
              paste(vapply(small_cohorts, function(x) x$cohort, character(1)), collapse = ", ")))
  }

  metadata <- list(
    estimator          = "sa",
    n_obs              = nrow(df),
    n_units            = length(unique(df[[id_var]])),
    n_cohorts          = length(cohort_sizes),
    control_group      = sa_control$group,
    control_cutoff_period = sa_control$cutoff %||% NA_real_,
    covariate_treatment = covariate_treatment(
      if (length(params$xformla_vars) > 0) "direct_or_interacted_with_time" else "none",
      cov_terms),
    cohort_sizes       = cohort_sizes,
    small_cohorts      = small_cohorts,
    reliability_notes  = as.list(reliability_notes),
    vcov_psd           = isTRUE(vcov_check$psd),
    warnings           = as.list(warnings_vec)
  )

  list(
    r_object    = model,
    rClass      = "fixest",
    std         = envelope(handle_id, overall, event_study, metadata),
    analysis_df = analysis_df
  )
}

# ---- BJS: didimputation::did_imputation -------------------------------------

est_bjs <- function(df, schema, params, handle_id) {
  if (!requireNamespace("didimputation", quietly = TRUE)) {
    stop("BJS estimator requires `didimputation` package. Run mcp/r/install_packages.R.",
         call. = FALSE)
  }
  if (!requireNamespace("data.table", quietly = TRUE)) {
    stop("BJS estimator requires `data.table` package.", call. = FALSE)
  }

  id_var           <- schema$id_var
  time_var         <- schema$time_var
  treat_timing_var <- schema$treat_timing_var
  outcome_var      <- params$outcome_var

  # No balance requirement: didimputation imputes Y(0) from untreated
  # observations and handles unbalanced panels.
  df <- encode_unit_ids(df, id_var)
  cohort_sizes <- summarize_cohort_sizes(df, treat_timing_var, id_var)
  df <- coerce_never_treated_for_estimator(df, treat_timing_var, "bjs")

  dt <- data.table::as.data.table(df)
  dt[[id_var]]           <- as.integer(dt[[id_var]])
  dt[[time_var]]         <- as.integer(dt[[time_var]])
  dt[[treat_timing_var]] <- as.numeric(dt[[treat_timing_var]])
  dt[[outcome_var]]      <- as.numeric(dt[[outcome_var]])

  # Build pretrends vector from min_e (if requested) down to -1
  pretrends_arg <- TRUE
  if (!is.null(params$min_e)) {
    me <- as.integer(params$min_e)
    if (me < 0) {
      # Only horizons that exist in the data: didimputation errors with
      # "Pretrends not found" otherwise.
      g_bjs <- dt[[treat_timing_var]]
      rel_bjs <- dt[[time_var]] - g_bjs
      available <- unique(rel_bjs[is.finite(rel_bjs) & g_bjs > 0 & rel_bjs < 0])
      pretrends_arg <- intersect(seq.int(me, -1L), available)
      if (length(pretrends_arg) == 0) pretrends_arg <- FALSE
    }
  }

  di_args <- list(
    data     = dt,
    yname    = outcome_var,
    gname    = treat_timing_var,
    tname    = time_var,
    idname   = id_var
  )
  cov_terms <- covariate_terms(df, id_var, time_var, params$xformla_vars)
  if (length(cov_terms$terms) > 0) {
    di_args$first_stage <- stats::as.formula(sprintf(
      "~ %s | %s + %s", paste(cov_terms$terms, collapse = " + "), id_var, time_var))
  }
  if (!is.null(params$cluster_var) && nzchar(params$cluster_var)) {
    di_args$cluster_var <- params$cluster_var
  }
  if (!is.null(params$weights_var) && nzchar(params$weights_var)) {
    di_args$wname <- params$weights_var
  }

  res <- do.call(didimputation::did_imputation,
                 c(di_args, list(horizon = TRUE, pretrends = pretrends_arg)))
  # The package's own static ATT (single `treat` term, own SE) is the overall
  # estimand; averaging horizon estimates would be a different, unweighted one.
  static <- as.data.frame(do.call(didimputation::did_imputation, di_args))
  # `did_imputation` returns a data.table/data.frame; tag it so the S3
  # extractor dispatch in step3_extractors.R can find a matching method.
  class(res) <- c("did_imputation_result", class(res))
  resdf <- as.data.frame(res)

  # res has columns term/estimate/std.error; term is "-3", "-2", ..., "0", "1", ...
  # or a grouped term string.
  term <- as.character(resdf$term)
  et <- parse_event_times(term)
  # Drop rows where the term doesn't parse to an integer (e.g. "overall")
  ok <- !is.na(et)
  et <- et[ok]
  estimate <- as.numeric(resdf$estimate[ok])
  se       <- as.numeric(resdf$std.error[ok])

  mask <- trim_event_window(et, params$min_e, params$max_e)
  et <- et[mask]; estimate <- estimate[mask]; se <- se[mask]

  overall <- make_overall(as.numeric(static$estimate[1]),
                          as.numeric(static$std.error[1]))
  event_study <- make_event_rows(et, estimate, se)

  store_object(handle_id, res)

  small_cohorts <- flag_small_cohorts(cohort_sizes, threshold = 2L)
  reliability_notes <- character()
  if (length(small_cohorts) > 0) {
    reliability_notes <- c(reliability_notes,
      sprintf("Small cohort(s) (< 2 units): %s — BJS imputation targets may be noisy for these cohorts.",
              paste(vapply(small_cohorts, function(x) x$cohort, character(1)), collapse = ", ")))
  }

  metadata <- list(
    estimator          = "bjs",
    n_obs              = nrow(df),
    n_units            = length(unique(df[[id_var]])),
    n_cohorts          = length(cohort_sizes),
    control_group      = "notyettreated",
    covariate_treatment = covariate_treatment(
      if (length(params$xformla_vars) > 0) "direct_or_interacted_with_time" else "none",
      cov_terms),
    overall_source     = "didimputation_static_att",
    cohort_sizes       = cohort_sizes,
    small_cohorts      = small_cohorts,
    reliability_notes  = as.list(reliability_notes),
    warnings           = list()
  )

  list(
    r_object = res,
    rClass   = "did_imputation_result",
    std      = envelope(handle_id, overall, event_study, metadata)
  )
}

# ---- Gardner: did2s::did2s -------------------------------------------------

DID2S_TREAT_COL <- ".did2s_treat"
DID2S_REL_COL   <- ".did2s_rel"

# fixest drops singleton fixed effects by default, which silently removes whole
# one-unit-per-period cohorts (e.g. mpdta's 2004 cohort). did2s() has no
# `fixef.rm` argument, so set it globally for the call and restore afterwards.
with_all_fixef_kept <- function(expr) {
  previous <- fixest::getFixest_estimation()$fixef.rm
  fixest::setFixest_estimation(fixef.rm = "none")
  on.exit(fixest::setFixest_estimation(fixef.rm = previous %||% "perfect"), add = TRUE)
  force(expr)
}

run_did2s <- function(df, outcome_var, first_stage, second_stage, cluster_var, weights_var) {
  args <- list(
    data         = df,
    yname        = outcome_var,
    first_stage  = first_stage,
    second_stage = second_stage,
    treatment    = DID2S_TREAT_COL,
    cluster_var  = cluster_var
  )
  if (!is.null(weights_var) && nzchar(weights_var)) args$weights <- weights_var
  with_all_fixef_kept(do.call(did2s::did2s, args))
}

# Relative event time per row: Inf for never-treated (reference pool), NA for
# treated observations outside [min_e, max_e]; NA rows leave the second-stage
# regression instead of being pooled into the reference group.
did2s_relative_time <- function(g, t, min_e, max_e) {
  treated <- is.finite(g) & g > 0
  rel <- ifelse(treated, as.numeric(t) - as.numeric(g), Inf)
  if (!is.null(min_e)) rel[treated & rel < as.numeric(min_e)] <- NA_real_
  if (!is.null(max_e)) rel[treated & rel > as.numeric(max_e)] <- NA_real_
  rel
}

est_did2s <- function(df, schema, params, handle_id) {
  if (!requireNamespace("did2s", quietly = TRUE)) {
    stop("did2s estimator requires `did2s` package. Run mcp/r/install_packages.R.",
         call. = FALSE)
  }

  id_var           <- schema$id_var
  time_var         <- schema$time_var
  treat_timing_var <- schema$treat_timing_var
  outcome_var      <- params$outcome_var

  df <- encode_unit_ids(df, id_var)
  cohort_sizes <- summarize_cohort_sizes(df, treat_timing_var, id_var)
  df <- coerce_never_treated_for_estimator(df, treat_timing_var, "did2s")

  g <- df[[treat_timing_var]]
  t <- df[[time_var]]
  df[[DID2S_TREAT_COL]] <- as.integer(is.finite(g) & g > 0 & t >= g)
  df[[DID2S_REL_COL]]   <- did2s_relative_time(g, t, params$min_e, params$max_e)
  n_window_dropped <- sum(is.na(df[[DID2S_REL_COL]]))

  cluster_var <- params$cluster_var
  if (is.null(cluster_var) || !nzchar(cluster_var)) cluster_var <- id_var

  fe <- sprintf("%s + %s", id_var, time_var)
  cov_terms <- covariate_terms(df, id_var, time_var, params$xformla_vars)
  rhs1 <- if (length(cov_terms$terms) > 0) paste(cov_terms$terms, collapse = " + ") else "0"
  first_stage <- stats::as.formula(sprintf("~ %s | %s", rhs1, fe))

  model <- run_did2s(df, outcome_var, first_stage,
                     stats::as.formula(sprintf("~ i(%s, ref = c(-1, Inf))", DID2S_REL_COL)),
                     cluster_var, params$weights_var)
  static <- run_did2s(df, outcome_var, first_stage,
                      stats::as.formula(sprintf("~ i(%s, ref = 0)", DID2S_TREAT_COL)),
                      cluster_var, params$weights_var)

  coefs <- stats::coef(model)
  V <- as.matrix(stats::vcov(model))
  event_time_all <- parse_event_times(names(coefs))
  keep <- !is.na(event_time_all)
  coefs <- coefs[keep]
  V <- V[keep, keep, drop = FALSE]
  event_time <- event_time_all[keep]

  mask <- trim_event_window(event_time, params$min_e, params$max_e)
  event_time <- event_time[mask]
  estimate   <- as.numeric(coefs[mask])
  V_trim     <- V[mask, mask, drop = FALSE]
  se_trim    <- sqrt(diag(V_trim))

  # Overall ATT = did2s's own static second stage (treated vs. imputed Y(0)).
  att <- as.numeric(stats::coef(static)[1])
  se_overall <- as.numeric(sqrt(diag(as.matrix(stats::vcov(static))))[1])

  warnings_vec <- c(collinearity_warning(model, "did2s"), pre_period_caveat("did2s"))
  if (n_window_dropped > 0) {
    warnings_vec <- c(warnings_vec, sprintf(
      "%d treated observation(s) outside the event window [%s, %s] were dropped from the event-study regression (not pooled into the reference group).",
      n_window_dropped, format(params$min_e %||% "-Inf"), format(params$max_e %||% "Inf")))
  }
  # PSD check on the trimmed VCOV (see est_sa for rationale).
  vcov_check <- check_vcov_psd(V_trim)
  if (!isTRUE(vcov_check$psd)) {
    warnings_vec <- c(warnings_vec,
      sprintf("Non-PSD VCOV on trimmed event window (min eigenvalue %.2e).",
              vcov_check$min_eig))
  }

  overall <- make_overall(att, se_overall)
  event_study <- make_event_rows(event_time, estimate, se_trim)

  store_object(handle_id, model)

  small_cohorts <- flag_small_cohorts(cohort_sizes, threshold = 2L)
  reliability_notes <- character()
  if (!isTRUE(vcov_check$psd)) {
    reliability_notes <- c(reliability_notes,
      sprintf("VCOV not positive semi-definite (min eigenvalue %.2e); inference may be unreliable.",
              vcov_check$min_eig))
  }
  if (length(small_cohorts) > 0) {
    reliability_notes <- c(reliability_notes,
      sprintf("Small cohort(s) (< 2 units): %s.",
              paste(vapply(small_cohorts, function(x) x$cohort, character(1)), collapse = ", ")))
  }

  metadata <- list(
    estimator          = "did2s",
    n_obs              = nrow(df),
    n_units            = length(unique(df[[id_var]])),
    n_cohorts          = length(cohort_sizes),
    control_group      = "notyettreated",
    covariate_treatment = covariate_treatment(
      if (length(params$xformla_vars) > 0) "direct_or_interacted_with_time" else "none",
      cov_terms),
    overall_source     = "did2s_static_second_stage",
    n_event_window_dropped = as.integer(n_window_dropped),
    cohort_sizes       = cohort_sizes,
    small_cohorts      = small_cohorts,
    reliability_notes  = as.list(reliability_notes),
    vcov_psd           = isTRUE(vcov_check$psd),
    warnings           = as.list(warnings_vec)
  )

  list(
    r_object = model,
    rClass   = "fixest",
    std      = envelope(handle_id, overall, event_study, metadata)
  )
}

# ---- Roth-Sant'Anna: staggered::staggered -----------------------------------

# The rows staggered::staggered uses (staggered 1.2: processDF, balance_df and
# its single-unit cohort check): it drops rows with a missing outcome, then
# units not observed in every remaining period, then cohorts with a single unit
# (the never-treated group included). `df` has staggered's coding (never
# treated = Inf). Returns a logical row mask.
STAGGERED_SAMPLE_NOTE <- paste("it leaves out units not observed in every period (after dropping",
                               "rows with a missing outcome) and cohorts of a single unit.")
staggered_sample_rows <- function(df, id_var, time_var, treat_timing_var, outcome_var) {
  ids <- as.character(df[[id_var]])
  keep <- !is.na(df[[outcome_var]])
  n_periods <- length(unique(df[[time_var]][keep]))
  rows_per_unit <- table(ids[keep])
  keep <- keep & ids %in% names(rows_per_unit)[rows_per_unit == n_periods]
  cohort <- as.character(df[[treat_timing_var]])
  units_per_cohort <- tapply(ids[keep], cohort[keep], function(x) length(unique(x)))
  keep & !(cohort %in% names(units_per_cohort)[units_per_cohort == 1])
}

est_staggered <- function(df, schema, params, handle_id) {
  if (!requireNamespace("staggered", quietly = TRUE)) {
    stop("staggered estimator requires `staggered` package. Run mcp/r/install_packages.R.",
         call. = FALSE)
  }

  if (!is.null(params$weights_var) && nzchar(params$weights_var)) {
    stop("staggered does not support sampling weights. Use CS or did2s instead.", call. = FALSE)
  }

  if (length(params$xformla_vars) > 0) {
    stop("staggered has no covariate support, so xformla_vars would be ignored. Use CS (doubly robust), SA, did2s or BJS for covariate adjustment, or drop xformla_vars.",
         call. = FALSE)
  }

  id_var           <- schema$id_var
  time_var         <- schema$time_var
  treat_timing_var <- schema$treat_timing_var
  outcome_var      <- params$outcome_var

  df <- encode_unit_ids(df, id_var)
  cohort_sizes <- summarize_cohort_sizes(df, treat_timing_var, id_var)
  coded <- coerce_never_treated_for_estimator(df, treat_timing_var, "staggered")
  # staggered estimates on part of the panel; the metadata describes those rows.
  in_sample <- staggered_sample_rows(coded, id_var, time_var, treat_timing_var, outcome_var)
  if (!any(in_sample)) {
    stop(paste("staggered: no unit outside a single-unit cohort has an outcome in every period,",
               "so there is no balanced panel to use."), call. = FALSE)
  }
  analysis_df <- df[in_sample, , drop = FALSE]
  n_used_units <- length(unique(analysis_df[[id_var]]))
  n_input_units <- length(unique(df[[id_var]]))
  df <- coded

  simple_args <- list(
    df       = df,
    i        = id_var,
    t        = time_var,
    g        = treat_timing_var,
    y        = outcome_var,
    estimand = "simple"
  )
  simple_res <- do.call(staggered::staggered, simple_args)

  # Build event-time vector over the rows staggered uses; default: min:max relative
  g <- df[[treat_timing_var]][in_sample]
  t <- df[[time_var]][in_sample]
  finite_g <- g[is.finite(g) & g > 0]
  if (length(finite_g) > 0) {
    max_rel <- as.integer(max(t) - min(finite_g))
    min_rel <- as.integer(min(t) - max(finite_g))
  } else {
    max_rel <- 0L; min_rel <- 0L
  }
  if (!is.null(params$min_e)) min_rel <- max(min_rel, as.integer(params$min_e))
  if (!is.null(params$max_e)) max_rel <- min(max_rel, as.integer(params$max_e))

  # After clamping, the requested window can collapse to min_rel > max_rel when
  # the user's min_e/max_e falls outside the panel's natural event range (e.g.
  # a single-cohort subset where both reduce to 0). seq.int(a, b) with a > b
  # produces a descending sequence which staggered::staggered interprets as
  # nonsense. Detect and skip the eventstudy call with a warning.
  warnings_stag <- c(pre_period_caveat("staggered"),
                     sample_units_warning("staggered", n_used_units, n_input_units,
                                          STAGGERED_SAMPLE_NOTE))
  es_res <- NULL
  if (min_rel > max_rel) {
    warnings_stag <- c(warnings_stag, sprintf(
      "staggered: requested event window min_e=%s / max_e=%s yields min_rel (%d) > max_rel (%d) after clamping to the panel's natural range. Event study skipped.",
      format(params$min_e %||% "NULL"), format(params$max_e %||% "NULL"),
      min_rel, max_rel))
  } else {
    es_args <- list(
      df        = df,
      i         = id_var,
      t         = time_var,
      g         = treat_timing_var,
      y         = outcome_var,
      estimand  = "eventstudy",
      eventTime = seq.int(min_rel, max_rel)
    )
    es_res <- tryCatch(
      do.call(staggered::staggered, es_args),
      error = function(e) {
        warnings_stag <<- c(warnings_stag, sprintf(
          "staggered event study failed and was skipped: %s", conditionMessage(e)))
        NULL
      })
  }
  es_res <- zero_staggered_reference(es_res)

  if (is.null(es_res)) {
    event_study <- list()
  } else {
    et <- as.integer(es_res$eventTime)
    event_study <- make_event_rows(
      et,
      as.numeric(es_res$estimate),
      as.numeric(es_res$se),
      reference = if (staggered_reference_flag(et, es_res$estimate, es_res$se)) -1L else NULL
    )
  }

  overall <- make_overall(simple_res$estimate, simple_res$se)

  # Store a wrapper that preserves both results for downstream extract
  combined <- list(simple = simple_res, eventstudy = es_res)
  class(combined) <- c("staggered_combined", "list")
  store_object(handle_id, combined)

  small_cohorts <- flag_small_cohorts(cohort_sizes, threshold = 2L)
  reliability_notes <- character()
  if (length(small_cohorts) > 0) {
    reliability_notes <- c(reliability_notes,
      sprintf("Small cohort(s) (< 2 units): %s.",
              paste(vapply(small_cohorts, function(x) x$cohort, character(1)), collapse = ", ")))
  }

  metadata <- list(
    estimator          = "staggered",
    n_obs              = nrow(analysis_df),
    n_units            = n_used_units,
    n_cohorts          = length(cohort_sizes),
    control_group      = "notyettreated",
    covariate_treatment = covariate_treatment("not_supported"),
    cohort_sizes       = cohort_sizes,
    small_cohorts      = small_cohorts,
    reliability_notes  = as.list(reliability_notes),
    warnings           = as.list(warnings_stag)
  )

  list(
    r_object    = combined,
    rClass      = "staggered_combined",
    std         = envelope(handle_id, overall, event_study, metadata),
    analysis_df = analysis_df
  )
}

# staggered normalizes its event study to e = -1: that row compares period
# g - 1 with itself, so its estimate and variance are zero by construction, and
# it is the reference period. Rounding can leave a residue that depends on the
# platform (R 4.5 on macOS gives exact zeros; R 4.6 on Linux does not), so an
# e = -1 row that is negligible next to the other rows is set to exactly zero.
# The reference flag, the extractor's drop of rows without a positive SE and
# replays then agree on every platform. An NA row is an event time staggered
# could not estimate, not the reference.
STAGGERED_REFERENCE_RTOL <- 1e-8

zero_staggered_reference <- function(es) {
  if (is.null(es) || nrow(es) == 0L) return(es)
  estimate <- as.numeric(es$estimate)
  se <- as.numeric(es$se)
  at_ref <- as.integer(es$eventTime) %in% -1L & !is.na(estimate)
  others <- c(abs(estimate[!at_ref]), se[!at_ref])
  scale <- if (any(is.finite(others))) max(others[is.finite(others)]) else 0
  if (!any(at_ref) || scale <= 0) return(es)
  # The SE is the square root of a variance that is zero up to rounding, so it
  # is compared on the variance scale.
  negligible <- at_ref & abs(estimate) <= STAGGERED_REFERENCE_RTOL * scale &
    (!is.finite(se) | se^2 <= STAGGERED_REFERENCE_RTOL * scale^2)
  if (!any(negligible)) return(es)
  zeroed <- es
  for (column in intersect(c("estimate", "se", "se_neyman"), names(es))) {
    zeroed[[column]][negligible] <- 0
  }
  zeroed
}

staggered_reference_flag <- function(et, estimate, se) {
  any(as.integer(et) %in% -1L & as.numeric(estimate) %in% 0 & as.numeric(se) %in% 0)
}

# ---- Dispatch router --------------------------------------------------------

# The stored estimate carries the envelope the tool returned, so did_report and
# its estimator-agreement table quote exactly those numbers instead of
# recomputing them (a recomputed CS bootstrap SE differs without the seed, and
# the BJS overall is its static ATT, not an average of event-time effects).
ESTIMATE_ENVELOPE_ATTR <- "did_envelope"

run_estimator <- function(estimator, df, schema, params, handle_id) {
  seed <- resolve_seed(params)
  # Always-treated units (first treated at or before the first observed
  # period) have no untreated outcome: drop them once, for every estimator.
  at_rows <- always_treated_rows(df, schema$time_var, schema$treat_timing_var)
  n_always <- length(unique(df[[schema$id_var]][at_rows]))
  if (n_always > 0) df <- df[!df[[schema$id_var]] %in% df[[schema$id_var]][at_rows], , drop = FALSE]
  result <- dispatch_estimator(estimator, df, schema, params, handle_id)
  # Cluster counts and event-time composition describe the estimator's own
  # sample when it reports one (the rows did or staggered used, SA's
  # control-cohort window).
  result$std <- with_cluster_metadata(result$std, result$analysis_df %||% df, schema, params, estimator)
  result$analysis_df <- NULL
  result$std$metadata$seed_used <- seed
  result$std$metadata$n_always_treated_dropped <- as.integer(n_always)
  if (n_always > 0) {
    result$std$metadata$warnings <- c(as.list(result$std$metadata$warnings), list(sprintf(
      "Dropped %d always-treated unit(s) (first treated at or before the first period, so no untreated outcome is observed).",
      n_always)))
  }
  stored <- result$r_object
  attr(stored, ESTIMATE_ENVELOPE_ATTR) <- result$std
  store_object(handle_id, stored)
  result
}

dispatch_estimator <- function(estimator, df, schema, params, handle_id) {
  switch(estimator,
    "cs"        = est_cs(df, schema, params, handle_id),
    "sa"        = est_sa(df, schema, params, handle_id),
    "bjs"       = est_bjs(df, schema, params, handle_id),
    "did2s"     = est_did2s(df, schema, params, handle_id),
    "staggered" = est_staggered(df, schema, params, handle_id),
    stop(sprintf("Unknown estimator '%s' (expected cs / sa / bjs / did2s / staggered)",
                 estimator), call. = FALSE)
  )
}
