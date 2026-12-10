# ============================================================================
# did-mcp — Step 3: did_robustness (one-at-a-time specification grid)
# ============================================================================
# Reruns a base specification, changing one choice per row: the estimator,
# cs's comparison group, anticipation, covariates, cs's estimation method,
# the clustering level and, on request, the sample without each treated
# cohort. Every row is a run_estimator() call, so a row equals did_estimate
# with the same arguments. Rows are scratch estimates: kept in memory only,
# never written to the session folder, and dropped once the row is recorded.
#
# Each row says whether it estimates the base's target (same_target): the same
# treated cohorts at the same post-treatment event times. Leaving a cohort out
# changes the target, and so can anticipation, which leaves out a cohort with
# no unanticipated base period. The summary keeps those rows apart.
#
# ## Contents
# - [Dimensions](#dimensions)
# - [Variants](#variants)
# - [Running a row](#running-a-row)
# - [Recording a row](#recording-a-row)
# - [Summary](#summary)
# - [Notes](#notes)
# - [Dispatch handler](#dispatch-handler)
# ============================================================================

# ## Dimensions
ROBUSTNESS_ESTIMATORS <- c("cs", "sa", "bjs", "did2s", "staggered")
ROBUSTNESS_DIMENSIONS <- c("estimator", "control_group", "anticipation", "covariates",
                           "est_method", "cluster", "drop_cohort")
# Leaving out each cohort changes the target and can mean many runs: opt-in.
ROBUSTNESS_DEFAULT_DIMENSIONS <- setdiff(ROBUSTNESS_DIMENSIONS, "drop_cohort")
ROBUSTNESS_MAX_COHORTS <- 20L
# Warnings and reliability notes kept per row; n_warnings counts them all.
ROBUSTNESS_MAX_ROW_NOTES <- 5L
CS_EST_METHODS <- c("dr", "ipw", "reg")
CS_ONLY <- "Applies to cs only."
# did warns with this text when it cannot compute an ATT(g,t) cell; before
# did 2.5.0 such a post-treatment cell can enter the overall ATT as 0.
CELL_FAILURE_WARNING <- "internal 2x2 DiD"
CELL_FAILURE_FIXED_IN <- "2.5.0"
# Estimates closer than this are the same estimate.
SAME_ESTIMATE_TOLERANCE <- 1e-10

# NULL for a missing value, so the row serializes it as JSON null.
value_or_null <- function(x) {
  if (is.null(x) || length(x) == 0L || (length(x) == 1L && is.na(x))) NULL else x
}

# ## Variants
variant <- function(dimension, label, estimator, params, df, dropped_cohort = NULL) {
  list(dimension = dimension, label = label, estimator = estimator, params = params,
       df = df, dropped_cohort = dropped_cohort)
}

# `estimator` is the estimator the row would have run.
skipped_variant <- function(dimension, label, reason, estimator) {
  list(dimension = dimension, label = label, skip = reason, estimator = estimator)
}

covariates_of <- function(params) as.character(unlist(params$xformla_vars))

estimator_variants <- function(base, df, schema) {
  lapply(setdiff(ROBUSTNESS_ESTIMATORS, base$estimator), function(est) {
    label <- sprintf("estimator = %s", est)
    if (est == "staggered" && length(covariates_of(base$params)) > 0L) {
      return(skipped_variant("estimator", label, "staggered takes no covariates.", est))
    }
    if (est == "staggered" && !is.null(value_or_null(base$params$weights_var))) {
      return(skipped_variant("estimator", label, "staggered takes no sampling weights.", est))
    }
    variant("estimator", label, est, base$params, df)
  })
}

# Without never-treated units, "nevertreated" means the last-treated cohort
# (cs_last_cohort_control); the label says so.
control_group_variants <- function(base, df, schema) {
  if (base$estimator != "cs") {
    return(list(skipped_variant("control_group", "control_group", CS_ONLY, base$estimator)))
  }
  current <- base$params$control_group %||% "notyettreated"
  other <- setdiff(c("nevertreated", "notyettreated"), current)
  last <- cs_last_cohort_control(df, schema$time_var, schema$treat_timing_var)
  describe <- function(group) {
    if (group == "nevertreated" && !is.null(last)) {
      sprintf("nevertreated, i.e. the last-treated cohort %s", format(last))
    } else group
  }
  list(variant("control_group", sprintf("control_group = %s (base: %s)", describe(other),
                                        describe(current)), "cs",
               utils::modifyList(base$params, list(control_group = other)), df))
}

anticipation_variants <- function(base, df, schema) {
  if (base$estimator != "cs") {
    return(list(skipped_variant("anticipation", "anticipation", CS_ONLY, base$estimator)))
  }
  current <- as.integer(base$params$anticipation %||% 0L)
  other <- if (current == 0L) 1L else 0L
  list(variant("anticipation", sprintf("anticipation = %d (base: %d)", other, current), "cs",
               utils::modifyList(base$params, list(anticipation = other)), df))
}

covariate_variants <- function(base, df, schema) {
  vars <- covariates_of(base$params)
  if (length(vars) == 0L) {
    return(list(skipped_variant("covariates", "no covariates", paste(
      "The base specification has no covariates; pass xformla_vars to compare",
      "estimates with and without them."), base$estimator)))
  }
  list(variant("covariates", sprintf("no covariates (base: %s)", paste(vars, collapse = ", ")),
               base$estimator, utils::modifyList(base$params, list(xformla_vars = character(0))), df))
}

est_method_variants <- function(base, df, schema) {
  if (base$estimator != "cs" || length(covariates_of(base$params)) == 0L) {
    return(list(skipped_variant("est_method", "est_method", paste(
      "Applies to cs with covariates; without covariates dr, ipw and reg give the same estimate."),
      base$estimator)))
  }
  current <- base$params$est_method %||% "dr"
  lapply(setdiff(CS_EST_METHODS, current), function(method) {
    variant("est_method", sprintf("est_method = %s (base: %s)", method, current), "cs",
            utils::modifyList(base$params, list(est_method = method)), df)
  })
}

# The alternative to the base clustering: the unit when the base clusters
# above it, otherwise the finest assignment level did_profile_design names
# (assignment_levels lists the finest first).
cluster_variants <- function(base, df, schema) {
  if (base$estimator == "staggered") {
    return(list(skipped_variant("cluster", "cluster_var", paste(
      "staggered has no clustering option: its design-based standard errors assume",
      "treatment timing is randomly assigned across units."), base$estimator)))
  }
  current <- resolve_cluster_var(df, schema, base$params) %||% schema$id_var
  other <- if (current != schema$id_var) schema$id_var else {
    levels <- assignment_levels(df, schema$id_var, schema$time_var, schema$treat_timing_var)
    if (length(levels) > 0L) levels[[1]]$var else NULL
  }
  if (is.null(other)) {
    return(list(skipped_variant("cluster", "cluster_var", paste(
      "No column above the unit keeps treatment timing constant (see did_profile_design), so",
      "the panel names no level above the unit to cluster at; if treatment was assigned",
      "above the unit, add that column to the panel."), base$estimator)))
  }
  list(variant("cluster", sprintf("cluster_var = %s (base: %s)", other, current), base$estimator,
               utils::modifyList(base$params, list(cluster_var = other)), df))
}

# Units first treated after the last period are never treated within the
# panel (did codes them so), so they are not a cohort to leave out.
treated_cohorts <- function(df, schema) {
  g <- df[[schema$treat_timing_var]]
  last_period <- suppressWarnings(max(as.numeric(df[[schema$time_var]]), na.rm = TRUE))
  after_panel <- !is.na(suppressWarnings(as.numeric(g))) & suppressWarnings(as.numeric(g)) > last_period
  treated <- !never_treated_rows(df, schema$treat_timing_var) &
    !always_treated_rows(df, schema$time_var, schema$treat_timing_var) & !after_panel
  list(g = g, treated = treated, cohorts = sort(unique(g[treated])))
}

drop_cohort_variants <- function(base, df, schema) {
  info <- treated_cohorts(df, schema)
  n <- length(info$cohorts)
  if (n < 2L) {
    return(list(skipped_variant("drop_cohort", "without each cohort",
      "Fewer than two treated cohorts: leaving one out leaves no treated cohort.", base$estimator)))
  }
  if (n > ROBUSTNESS_MAX_COHORTS) {
    return(list(skipped_variant("drop_cohort", "without each cohort", sprintf(
      "%d treated cohorts; leaving each out is limited to %d.", n, ROBUSTNESS_MAX_COHORTS),
      base$estimator)))
  }
  lapply(info$cohorts, function(cohort) {
    drop <- info$treated & info$g == cohort
    n_units <- length(unique(df[[schema$id_var]][drop]))
    variant("drop_cohort", sprintf("without cohort %s (%d units)", format(cohort), n_units),
            base$estimator, base$params, df[!drop, , drop = FALSE], dropped_cohort = cohort)
  })
}

build_variants <- function(base, df, schema, dimensions) {
  builders <- list(
    estimator = estimator_variants, control_group = control_group_variants,
    anticipation = anticipation_variants, covariates = covariate_variants,
    est_method = est_method_variants, cluster = cluster_variants,
    drop_cohort = drop_cohort_variants)
  unlist(lapply(dimensions, function(d) builders[[d]](base, df, schema)), recursive = FALSE)
}

# ## Running a row
# Runs one variant, keeping its warnings with the row instead of the response,
# and frees the estimate, which the store keeps in memory only.
run_variant <- function(v, schema, scratch_id) {
  warns <- character()
  std <- tryCatch(
    withCallingHandlers(
      with_memory_only_store(run_estimator(v$estimator, v$df, schema, v$params, scratch_id)$std),
      warning = function(w) {
        warns <<- c(warns, conditionMessage(w))
        invokeRestart("muffleWarning")
      }),
    error = function(e) structure(list(message = conditionMessage(e)), class = "row_error"),
    finally = drop_object(scratch_id))
  reported <- if (inherits(std, "row_error")) character() else as.character(unlist(std$metadata$warnings))
  all_warnings <- unique(c(reported, warns))
  list(std = std, warnings = all_warnings,
       failed_cells = any(grepl(CELL_FAILURE_WARNING, all_warnings, fixed = TRUE)))
}

# The (event time, cohort) cells an overall ATT averages over, as "e:g" keys:
# the treated cohorts at each post-treatment event time the row's event study
# estimated. NULL when the estimate reports no composition.
target_cells <- function(std) {
  comp <- std$metadata$event_composition
  if (is.null(comp)) return(NULL)
  sort(unique(unlist(lapply(comp, function(r) {
    e <- as.numeric(r$event_time)
    g <- as.numeric(unlist(r$cohorts))
    if (length(e) != 1L || is.na(e) || e < 0 || length(g) == 0L) character() else paste(e, g, sep = ":")
  }))))
}

cells_cohorts <- function(cells) sort(unique(as.numeric(sub("^[^:]*:", "", cells))))

# ## Recording a row
row_settings <- function(v) {
  cs <- identical(v$estimator, "cs")
  list(
    anticipation = if (cs) as.integer(v$params$anticipation %||% 0L) else NULL,
    est_method   = if (cs && length(covariates_of(v$params)) > 0L) v$params$est_method %||% "dr" else NULL,
    covariates   = as.list(covariates_of(v$params)))
}

# Where a row's 95% CI lies: "below" or "above" zero, or "includes_zero"; NA
# without an interval.
grid_ci_side <- function(r) {
  if (!is.numeric(r$ci_lower) || !is.numeric(r$ci_upper)) return(NA_character_)
  if (r$ci_lower > 0) "above" else if (r$ci_upper < 0) "below" else "includes_zero"
}

ok_record <- function(index, v, outcome, base_att, base_cells) {
  md <- outcome$std$metadata
  ov <- outcome$std$overall
  cl <- md$clusters %||% list()
  cells <- target_cells(outcome$std)
  notes <- as.character(unlist(md$reliability_notes))
  record <- list(row = index, dimension = v$dimension, change = v$label, estimator = v$estimator,
    status = "ok",
    att = value_or_null(ov$att), se = value_or_null(ov$se),
    ci_lower = value_or_null(ov$ci_lower), ci_upper = value_or_null(ov$ci_upper),
    pvalue = value_or_null(ov$pvalue),
    diff_from_base = value_or_null(ov$att - base_att),
    same_target = if (!is.null(cells) && !is.null(base_cells)) identical(cells, base_cells),
    cohorts = if (!is.null(cells)) as.list(cells_cohorts(cells)),
    n_units = value_or_null(md$n_units),
    control_group = value_or_null(md$control_group),
    cluster_var = value_or_null(cl$var),
    clustering_applied = value_or_null(cl$applied),
    n_clusters = value_or_null(cl$n_clusters),
    n_treated_clusters = value_or_null(cl$n_treated_clusters),
    dropped_cohort = value_or_null(v$dropped_cohort),
    overall_source = value_or_null(md$overall_source),
    n_warnings = length(outcome$warnings),
    warnings = as.list(utils::head(outcome$warnings, ROBUSTNESS_MAX_ROW_NOTES)),
    reliability_notes = as.list(utils::head(notes, ROBUSTNESS_MAX_ROW_NOTES)))
  record$ci_side <- value_or_null(grid_ci_side(record))
  c(record, row_settings(v))
}

row_record <- function(index, v, outcome, base_att, base_cells) {
  if (!is.null(v$skip)) {
    return(list(row = index, dimension = v$dimension, change = v$label, estimator = v$estimator,
                status = "skipped", message = v$skip))
  }
  if (inherits(outcome$std, "row_error")) {
    return(c(list(row = index, dimension = v$dimension, change = v$label,
                  estimator = v$estimator, status = "error", message = outcome$std$message),
             row_settings(v)))
  }
  ok_record(index, v, outcome, base_att, base_cells)
}

# ## Summary
# Range, sign and significance changes of a set of rows, against the base.
# The distance from the base (`diff`) only means something for rows that
# estimate the base's target.
# Without a finite base estimate there is no distance, and without a sign
# (a base of exactly 0) no opposite sign.
estimate_block <- function(rows, base, diff) {
  atts <- vapply(rows, function(r) r$att, numeric(1))
  base_side <- grid_ci_side(base)
  sides <- vapply(rows, grid_ci_side, character(1))
  changed <- rows[!is.na(sides) & !is.na(base_side) & sides != base_side]
  have <- length(atts) > 0L
  base_att <- if (is.numeric(base$att) && length(base$att) == 1L && is.finite(base$att)) base$att
  base_sign <- if (!is.null(base_att)) sign(base_att) else 0
  block <- list(
    n = length(rows),
    rows = as.list(vapply(rows, function(r) as.integer(r$row), integer(1))),
    att_min = if (have) min(atts), att_max = if (have) max(atts),
    n_opposite_sign = if (have && base_sign != 0) sum(sign(atts) == -base_sign),
    rows_changing_significance = as.list(vapply(changed, function(r) as.integer(r$row), integer(1))))
  if (diff) block$max_abs_diff_from_base <- if (have && !is.null(base_att)) max(abs(atts - base_att))
  block
}

grid_summary <- function(rows) {
  base <- rows[[1]]
  status <- vapply(rows, function(r) r$status, character(1))
  estimated <- Filter(function(r) identical(r$status, "ok") && is.numeric(r$att), rows)
  target <- vapply(estimated, function(r) if (is.null(r$same_target)) NA else r$same_target,
                   logical(1))
  sides <- vapply(estimated, grid_ci_side, character(1))
  list(
    base_att = value_or_null(base$att), base_se = value_or_null(base$se),
    base_ci_side = value_or_null(grid_ci_side(base)),
    n_rows = length(rows), n_ok = sum(status == "ok"),
    n_error = sum(status == "error"), n_skipped = sum(status == "skipped"),
    n_ci_excludes_zero = sum(sides %in% c("below", "above")),
    same_target = estimate_block(estimated[target %in% TRUE], base, diff = TRUE),
    other_target = estimate_block(estimated[target %in% FALSE], base, diff = FALSE),
    n_target_unknown = sum(is.na(target)))
}

# ## Notes
ok_rows_of <- function(rows, dimension) {
  Filter(function(r) identical(r$dimension, dimension) && identical(r$status, "ok"), rows)
}

GRID_READING_NOTES <- c(
  paste("Fix the base specification before reading this grid and report it as the main",
        "estimate. The grid shows how much the estimate depends on each choice; picking",
        "a row after seeing the results is specification searching."),
  paste("Each row changes one choice and keeps the rest of the base specification.",
        "same_target marks the rows that estimate the base's target: the same treated cohorts",
        "at each post-treatment event time. summary$same_target covers those rows;",
        "summary$other_target covers rows that estimate other cohorts, whose difference from",
        "the base mixes the change with the change of target."),
  paste("rows_changing_significance lists rows whose 95% CI lies differently from the base's",
        "(below zero, including zero, or above it); rows without an interval are not listed.",
        "Rows share the data and are not separate tests: when the base interval is close to",
        "zero, some rows will cross it even if every specification is valid. For each such row,",
        "say whether its estimate moved toward zero or its interval widened (fewer units or",
        "treated clusters: see n_treated_clusters and reliability_notes). A row's interval is",
        "not a test of its difference from the base."))

BASE_PERIOD_NOTE <- paste(
  "The base period is not varied: for post-treatment cells cs compares each period with the",
  "last period before g - anticipation under either base_period, so the overall ATT is the same.")

estimator_notes <- function(rows) {
  if (length(ok_rows_of(rows, "estimator")) == 0L) return(character())
  stag <- Filter(function(r) identical(r$change, "estimator = staggered"), ok_rows_of(rows, "estimator"))
  paste(c(paste("Estimator rows report each estimator's overall ATT, as did_estimate does (bjs and did2s:",
          "the package's static ATT). They differ in comparison group and assumptions: cs uses its",
          "control_group, sa never-treated units (or the last-treated cohort), bjs and did2s all",
          "untreated observations (parallel trends in every period), and staggered assumes",
          "treatment timing is random. Each package computes its own standard error, so compare",
          "estimator rows by their estimates more than by their intervals. Settings for cs only",
          "(control_group, anticipation, est_method) do not carry over to the other estimators."),
    if (length(stag) > 0L && identical(stag[[1]]$clustering_applied, FALSE)) paste(
      "staggered cannot cluster: its row's standard error treats units as independent",
      "(clustering_applied: false).")), collapse = " ")
}

# What a row with another target estimates, in words.
target_change <- function(row, base) {
  rc <- as.numeric(unlist(row$cohorts))
  bc <- as.numeric(unlist(base$cohorts))
  if (setequal(rc, bc)) return("the base's cohorts at other event times")
  sprintf("cohort(s) %s, not the base's %s", paste(rc, collapse = ", "), paste(bc, collapse = ", "))
}

anticipation_notes <- function(rows, base) {
  hit <- ok_rows_of(rows, "anticipation")
  if (length(hit) == 0L) return(character())
  row <- hit[[1]]
  general <- paste("anticipation = k moves cs's base period to the last period before g - k and,",
                   "with not-yet-treated controls, uses as controls only units untreated through t + k.")
  if (!identical(row$same_target, FALSE)) return(general)
  paste(general, anticipation_target_text(row, base))
}

# Which of the two left a cohort out, and what to compare instead.
anticipation_target_text <- function(row, base) {
  rc <- as.numeric(unlist(row$cohorts))
  bc <- as.numeric(unlist(base$cohorts))
  lost <- setdiff(bc, rc)
  gained <- setdiff(rc, bc)
  cohorts <- function(g) paste(format(g), collapse = ", ")
  if (length(lost) > 0L && length(gained) == 0L) {
    compare <- if (length(lost) == 1L) {
      sprintf("the estimate without cohort %s (the drop_cohort dimension)", cohorts(lost))
    } else "an estimate for the same cohorts"
    return(sprintf(paste("Row %d leaves out cohort(s) %s, which have no unanticipated base period",
                         "under anticipation = %s, so it has a different target: compare it with %s,",
                         "not with the base."), row$row, cohorts(lost), format(row$anticipation), compare))
  }
  if (length(gained) > 0L && length(lost) == 0L) {
    return(sprintf(paste("Row %d also estimates cohort(s) %s, which the base leaves out (no",
                         "unanticipated base period under the base's anticipation = %s), so it has a",
                         "different target: to compare at the base's target, rerun anticipation = %s",
                         "without cohort(s) %s."), row$row, cohorts(gained), format(base$anticipation),
                   format(row$anticipation), cohorts(gained)))
  }
  sprintf(paste("Row %d estimates %s, a different target: compare it with an estimate for the same",
                "cohorts, not with the base."), row$row, target_change(row, base))
}

cluster_grid_notes <- function(rows, base, id_var) {
  hit <- ok_rows_of(rows, "cluster")
  if (length(hit) == 0L) return(character())
  row <- hit[[1]]
  if (is.numeric(row$att) && is.numeric(base$att) &&
      abs(row$att - base$att) > SAME_ESTIMATE_TOLERANCE * max(1, abs(base$att))) {
    return(paste("The cluster row also changed the estimate: rows with a missing cluster value are",
                 "dropped, so the two rows use different samples (see n_units)."))
  }
  only_se <- "The cluster row changes only the standard error and the confidence interval."
  if (identical(row$cluster_var, id_var)) {
    return(paste(only_se, "The unit-level row shows how much clustering matters; it is not an",
                 "alternative standard error to report."))
  }
  paste(only_se, sprintf(paste("Treatment timing is constant within %s: if treatment was assigned",
                               "at that level, the base should cluster there. Choose the level by",
                               "how treatment was assigned, not by the grid."), row$cluster_var))
}

# Only cs and sa keep the last-treated cohort as the comparison group when no
# unit is never treated; bjs, did2s and staggered keep it in the target.
LAST_COHORT_CONTROL_ESTIMATORS <- c("cs", "sa")

drop_cohort_notes <- function(rows, control_cohort) {
  if (length(ok_rows_of(rows, "drop_cohort")) == 0L) return(character())
  if (!rows[[1]]$estimator %in% LAST_COHORT_CONTROL_ESTIMATORS) control_cohort <- NULL
  paste(c(paste("A row without a cohort estimates the remaining cohorts' overall ATT, a different",
          "target. A large change means the cohort's effects differ from the rest's (often",
          "because it is observed at longer exposures) and carry much weight. With not-yet-treated",
          "controls, leaving a cohort out also removes it from earlier cohorts' comparison group."),
    if (!is.null(control_cohort)) sprintf(paste(
      "Without never-treated units the last-treated cohort (%s) is the comparison group, not",
      "part of the target: leaving it out makes the next cohort the comparison group and drops",
      "the periods from that cohort's treatment on."), format(control_cohort))), collapse = " ")
}

unknown_target_notes <- function(rows) {
  unknown <- Filter(function(r) identical(r$status, "ok") && is.null(r$same_target), rows)
  if (length(unknown) == 0L) return(character())
  sprintf(paste("Row(s) %s report no event-time composition (for example staggered without",
                "never-treated units, which has no event study), so whether they keep the base's",
                "target is unknown (same_target: null); both summary blocks leave them out."),
          paste(vapply(unknown, function(r) as.character(r$row), character(1)), collapse = ", "))
}

cell_failure_notes <- function(failed_rows) {
  if (length(failed_rows) == 0L || !requireNamespace("did", quietly = TRUE)) return(character())
  installed <- utils::packageVersion("did")
  if (installed >= CELL_FAILURE_FIXED_IN) return(character())
  sprintf(paste("Row(s) %s: did could not compute some ATT(g,t) cells ('%s' warnings). did %s,",
                "like every version before %s, can count a failed post-treatment cell as 0 in the",
                "overall ATT: treat these rows as failed, or update did."),
          paste(failed_rows, collapse = ", "), CELL_FAILURE_WARNING, as.character(installed),
          CELL_FAILURE_FIXED_IN)
}

grid_notes <- function(rows, context) {
  base <- rows[[1]]
  any_cs <- any(vapply(rows, function(r) identical(r$status, "ok") && identical(r$estimator, "cs"),
                       logical(1)))
  c(GRID_READING_NOTES,
    if (any_cs) BASE_PERIOD_NOTE,
    estimator_notes(rows),
    anticipation_notes(rows, base),
    cluster_grid_notes(rows, base, context$id_var),
    drop_cohort_notes(rows, context$control_cohort),
    unknown_target_notes(rows),
    cell_failure_notes(context$failed_cell_rows))
}

# ## Dispatch handler
robustness_base <- function(params) {
  estimator <- params$estimator %||% "cs"
  if (!estimator %in% ROBUSTNESS_ESTIMATORS) {
    stop(sprintf("robustness: unknown estimator '%s'", estimator), call. = FALSE)
  }
  dimensions <- as.character(unlist(params$vary %||% ROBUSTNESS_DEFAULT_DIMENSIONS))
  unknown <- setdiff(dimensions, ROBUSTNESS_DIMENSIONS)
  if (length(unknown) > 0L) {
    stop(sprintf("robustness: unknown dimension(s) %s (expected %s)",
                 paste(unknown, collapse = ", "), paste(ROBUSTNESS_DIMENSIONS, collapse = ", ")),
         call. = FALSE)
  }
  list(estimator = estimator, dimensions = unique(dimensions), params = params)
}

robustness_schema <- function(params) {
  if (is.null(params$panel_id)) stop("robustness: `panel_id` is required", call. = FALSE)
  if (is.null(params$outcome_var) || !nzchar(params$outcome_var)) {
    stop("robustness: `outcome_var` is required.", call. = FALSE)
  }
  schema <- list(id_var = params$id_var, time_var = params$time_var,
                 treat_timing_var = params$treat_timing_var, treat_var = params$treat_var,
                 outcome_var = params$outcome_var)
  if (is.null(schema$id_var) || is.null(schema$time_var) || is.null(schema$treat_timing_var)) {
    stop("robustness: id_var / time_var / treat_timing_var are required.", call. = FALSE)
  }
  schema
}

dispatch_robustness <- function(id, params) {
  run_with_capture(id, function() {
    schema <- robustness_schema(params)
    base <- robustness_base(params)
    df <- get_object(params$panel_id)
    scratch <- sprintf("robustness_scratch_%s", id)
    base_variant <- variant("base", "base specification", base$estimator, params, df)
    base_run <- run_variant(base_variant, schema, scratch)
    if (inherits(base_run$std, "row_error")) {
      stop(sprintf("robustness: the base specification failed: %s", base_run$std$message),
           call. = FALSE)
    }
    base_att <- base_run$std$overall$att
    base_cells <- target_cells(base_run$std)
    variants <- c(list(base_variant), build_variants(base, df, schema, base$dimensions))
    runs <- c(list(base_run), lapply(variants[-1], function(v) {
      if (is.null(v$skip)) run_variant(v, schema, scratch)
    }))
    rows <- lapply(seq_along(variants), function(i) {
      row_record(i, variants[[i]], runs[[i]], base_att, base_cells)
    })
    context <- list(
      id_var = schema$id_var,
      control_cohort = cs_last_cohort_control(df, schema$time_var, schema$treat_timing_var),
      failed_cell_rows = which(vapply(runs, function(r) isTRUE(r$failed_cells), logical(1))))
    # seed_used lets a replay export make the bootstrap seed explicit.
    list(result = list(panel = params$panel_id, base_estimator = base$estimator,
                       dimensions = as.list(base$dimensions), rows = rows,
                       summary = grid_summary(rows), notes = as.list(grid_notes(rows, context)),
                       seed_used = resolve_seed(params)))
  })
}
