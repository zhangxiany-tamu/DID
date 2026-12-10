# ## Contents
# - [Checks](#checks)
# - [Dispatch handler](#dispatch-handler)
#
# ============================================================================
# did-mcp — Step 1: did_check_panel
# ============================================================================
# Runs the six panel integrity checks from the skill doc and returns a single
# structured report. The six check_*() functions below are byte-aligned copies
# of the ones in skill/references/did-step-1-treatment-structure.md; change
# both together (scripts/step1-mirror.test.mjs checks that they match).
# ============================================================================

# ## Checks
check_panel_uniqueness <- function(data, id_var, time_var) {
  dups <- duplicated(data[, c(id_var, time_var)]) |
          duplicated(data[, c(id_var, time_var)], fromLast = TRUE)
  n_dups <- sum(dups)
  if (n_dups > 0) {
    warning(sprintf("%d duplicate unit-time observations found. Panel must have unique (id, time) pairs.", n_dups))
    dup_examples <- unique(data[dups, c(id_var, time_var)])[1:min(5, sum(dups)), ]
    print(dup_examples)
  } else {
    cat("OK: All unit-time pairs are unique.\n")
  }
  n_dups == 0
}

check_timing_consistency <- function(data, id_var, treat_timing_var) {
  inconsistent <- character()
  for (uid in unique(data[[id_var]])) {
    vals <- unique(data[[treat_timing_var]][data[[id_var]] == uid])
    vals <- vals[!is.na(vals)]
    if (length(vals) > 1) {
      inconsistent <- c(inconsistent, as.character(uid))
    }
  }
  if (length(inconsistent) > 0) {
    warning(sprintf(
      "%d unit(s) have inconsistent treatment timing (e.g., %s). The gname variable must be constant within each unit.",
      length(inconsistent), paste(head(inconsistent, 5), collapse = ", ")))
  } else {
    cat("OK: Treatment timing is constant within each unit.\n")
  }
  length(inconsistent) == 0
}

check_panel_balance <- function(data, id_var, time_var) {
  obs_per_unit <- table(data[[id_var]])
  n_periods <- length(unique(data[[time_var]]))

  fully_observed <- sum(obs_per_unit == n_periods)
  partially_observed <- sum(obs_per_unit < n_periods)
  n_units <- length(obs_per_unit)

  cat(sprintf("Total units: %d\n", n_units))
  cat(sprintf("Total periods: %d\n", n_periods))
  cat(sprintf("Fully observed: %d (%.1f%%)\n", fully_observed, 100 * fully_observed / n_units))
  cat(sprintf("Partially observed: %d (%.1f%%)\n", partially_observed, 100 * partially_observed / n_units))

  if (partially_observed > 0) {
    min_obs <- min(obs_per_unit)
    cat(sprintf("Min observations per unit: %d (of %d periods)\n", min_obs, n_periods))
    cat("Note: did::att_gt drops these units (allow_unbalanced_panel = TRUE keeps\n")
    cat("      them but uses noisier repeated cross-section estimators), and so does\n")
    cat("      staggered (with a warning); bacon() needs a balanced panel; fixest,\n")
    cat("      didimputation and did2s use the available observations.\n")
  }

  invisible(list(
    is_balanced = (partially_observed == 0),
    n_units = n_units,
    n_periods = n_periods,
    fully_observed = fully_observed
  ))
}

check_sentinel_values <- function(data, id_var, time_var, treat_timing_var) {
  g <- data[[treat_timing_var]]
  sentinel <- attr(data, "did_never_treated_sentinels")[[treat_timing_var]]
  if (!is.null(sentinel)) g[!is.na(g) & g == sentinel] <- 0
  time_range <- range(data[[time_var]], na.rm = TRUE)

  # Get unique gname values (excluding NA, 0, Inf)
  g_vals <- unique(g[!is.na(g) & g != 0 & !is.infinite(g)])

  # Only first-treatment periods AFTER the last sample period can be
  # never-treated sentinels (e.g. 9999). Values before the first period are
  # always-treated units, reported by check_already_treated(); they must be
  # dropped, never recoded as never-treated.
  out_of_range <- g_vals[g_vals > time_range[2]]

  if (length(out_of_range) > 0) {
    warning(sprintf(
      "Possible sentinel values in '%s': %s\n  Sample time range: [%s, %s]\n  These may be never-treated units coded with an out-of-range value (first treatment after the last sample period).\n  If they are never-treated, recode them with recode_never_treated() (0 for did/didimputation, Inf for sunab/staggered).",
      treat_timing_var, paste(out_of_range, collapse = ", "),
      time_range[1], time_range[2]))
  } else {
    cat("OK: No treatment timing values lie after the last sample period.\n")
  }
  invisible(out_of_range)
}

check_already_treated <- function(data, id_var, time_var, treat_timing_var) {
  min_time <- min(data[[time_var]], na.rm = TRUE)
  g <- data[[treat_timing_var]]
  sentinel <- attr(data, "did_never_treated_sentinels")[[treat_timing_var]]
  if (!is.null(sentinel)) g[!is.na(g) & g == sentinel] <- 0

  # Get one gname per unit
  unit_g <- tapply(g, data[[id_var]], function(x) {
    vals <- unique(x[!is.na(x) & x != 0 & !is.infinite(x)])
    if (length(vals) == 0) return(NA_real_)
    vals[1]
  })

  already <- names(unit_g)[!is.na(unit_g) & unit_g <= min_time]

  if (length(already) > 0) {
    warning(sprintf(
      "%d unit(s) treated at or before first period (%s): %s\n  These are 'always treated' in the sample: they have no pre-treatment period, so no untreated outcome is observed for them.\n  Recommended: DROP them before estimation (did::att_gt drops them itself).\n  Do NOT recode them as never-treated (gname = 0/NA/Inf): that would put treated units in the control group and bias the estimates.\n  Consequences if kept: long noisy leads, collinearity, non-PSD VCOV.",
      length(already), min_time,
      paste(head(already, 5), collapse = ", ")))
  } else {
    cat("OK: No units treated before the sample begins.\n")
  }
  invisible(already)
}

check_future_treatment <- function(data, id_var, time_var, treat_timing_var) {
  max_time <- max(data[[time_var]], na.rm = TRUE)
  g <- data[[treat_timing_var]]
  sentinel <- attr(data, "did_never_treated_sentinels")[[treat_timing_var]]
  if (!is.null(sentinel)) g[!is.na(g) & g == sentinel] <- 0

  # Get one gname per unit (excluding never-treated)
  unit_g <- tapply(g, data[[id_var]], function(x) {
    vals <- unique(x[!is.na(x) & x != 0 & !is.infinite(x)])
    if (length(vals) == 0) return(NA_real_)
    vals[1]
  })

  future <- names(unit_g)[!is.na(unit_g) & unit_g > max_time]

  if (length(future) > 0) {
    warning(sprintf(
      "%d unit(s) have treatment timing after the last observed period (%s).\n  These units are never observed as treated. Recode them to never-treated\n  with recode_never_treated() before estimation, or they create a phantom cohort.\n  Affected units (first 5): %s",
      length(future), max_time,
      paste(head(future, 5), collapse = ", ")))
  } else {
    cat("OK: All treatment timing values are within or before the sample range.\n")
  }
  invisible(future)
}

# ---- Dispatch handler -------------------------------------------------------

# ## Dispatch handler
dispatch_check_panel <- function(id, params) {
  run_with_capture(id, function() {
    panel_id <- params$panel_id
    if (is.null(panel_id)) stop("check_panel: `panel_id` is required", call. = FALSE)

    df <- get_object(panel_id)

    id_var           <- params$id_var
    time_var         <- params$time_var
    treat_timing_var <- params$treat_timing_var
    if (is.null(id_var) || is.null(time_var) || is.null(treat_timing_var)) {
      stop("check_panel: id_var / time_var / treat_timing_var are required (read from panel handle's schema).", call. = FALSE)
    }

    u  <- check_panel_uniqueness(df, id_var, time_var)
    t_ <- check_timing_consistency(df, id_var, treat_timing_var)
    b  <- check_panel_balance(df, id_var, time_var)
    s  <- check_sentinel_values(df, id_var, time_var, treat_timing_var)
    a  <- check_already_treated(df, id_var, time_var, treat_timing_var)
    f  <- check_future_treatment(df, id_var, time_var, treat_timing_var)

    overall_ok <- isTRUE(u) && isTRUE(t_) && isTRUE(b$is_balanced) &&
                  length(s) == 0 && length(a) == 0 && length(f) == 0

    result <- list(
      uniqueness       = list(ok = isTRUE(u)),
      timing           = list(ok = isTRUE(t_)),
      balance          = list(
        is_balanced    = isTRUE(b$is_balanced),
        n_units        = b$n_units,
        n_periods      = b$n_periods,
        fully_observed = b$fully_observed
      ),
      sentinels        = list(ok = length(s) == 0,
                              out_of_range = as.list(as.numeric(s))),
      already_treated  = list(ok = length(a) == 0,
                              unit_ids = as.list(a)),
      future_treatment = list(ok = length(f) == 0,
                              unit_ids = as.list(f)),
      overall_ok       = overall_ok
    )

    list(
      result         = result,
      objectsCreated = list()  # informational tool; creates no handles
    )
  })
}
