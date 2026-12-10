# ## Contents
# - [Never-treated coercion](#never-treated-coercion)
# - [Cohort-size summary](#cohort-size-summary)
# - [Small-cohort flag](#small-cohort-flag)
# - [Panel balance check (silent)](#panel-balance-check-silent)
# - [VCOV diagnostics](#vcov-diagnostics)
# - [Envelope builders](#envelope-builders)
# - [fixest / sunab VCOV extraction](#fixest--sunab-vcov-extraction)
# - [Event-time name parsing](#event-time-name-parsing)
# - [Seeds, unit IDs, covariates](#seeds-unit-ids-covariates)
# - [Clusters and event-time composition](#clusters-and-event-time-composition)
#
# ============================================================================
# did-mcp — Step 3 common helpers
# ============================================================================
# Shared utilities for the five Step 3 estimator wrappers:
#   * coerce_never_treated_for_estimator — map gname sentinels per estimator
#   * summarize_cohort_sizes             — {<cohort>: n_units, ...}
#   * check_vcov_psd                     — report non-PSD VCOV + min eigenvalue
#   * standardize_overall / standardize_event_study — build the JSON envelope
#   * envelope                            — assemble the final list
# Each estimator wrapper (step3_estimators.R) calls these to emit a consistent
# JSON shape across all five packages.
# ============================================================================

# ## Never-treated coercion
# Each estimator expects gname to encode never-treated with a specific sentinel.
# Finite sentinels are recognized only when created by our recoding helper.
# Imported finite values require an explicit, design-informed recoding.

coerce_never_treated_for_estimator <- function(df, gname, estimator) {
  target <- switch(estimator,
    "cs"        = "zero",
    "sa"        = "inf",
    "staggered" = "inf",
    "bjs"       = "zero",                    # documented didimputation convention
    "did2s"     = "zero",                    # did2s uses a binary treat col
    stop(sprintf("coerce_never_treated_for_estimator: unknown estimator '%s'", estimator),
         call. = FALSE)
  )

  recode_never_treated(df, gname, target)
}

# ## Cohort-size summary
summarize_cohort_sizes <- function(df, gname, id_var) {
  g <- df[[gname]]
  is_never <- never_treated_rows(df, gname)
  sub <- df[!is_never, c(id_var, gname), drop = FALSE]
  if (nrow(sub) == 0) return(list())
  # first g per unit
  first_g <- tapply(sub[[gname]], sub[[id_var]], function(x) x[1])
  tbl <- table(first_g)
  out <- as.list(as.integer(tbl))
  names(out) <- as.character(names(tbl))
  out
}

# ## Small-cohort flag
# Given a cohort_sizes list ({cohort: n_units}), return a list of the cohorts
# with fewer than `threshold` units. Estimators (did, fixest::sunab) silently
# drop these in several common cases, which agents and downstream consumers
# need to see. Default threshold of 2 matches `did`'s "single cross-sectional
# unit" drop path.

flag_small_cohorts <- function(cohort_sizes, threshold = 2L) {
  if (length(cohort_sizes) == 0) return(list())
  sizes <- unlist(cohort_sizes)
  small <- sizes[sizes < threshold]
  if (length(small) == 0) return(list())
  mapply(
    function(cohort, n) list(cohort = as.character(cohort), n_units = as.integer(n)),
    names(small), small,
    SIMPLIFY = FALSE, USE.NAMES = FALSE
  )
}

# ## Panel balance check (silent)
# step1_checks.R::check_panel_balance() prints to stdout. Step 3 wrappers need
# a silent balance probe — we do not want the cat() output captured into the
# RpcResponse.stdout field every time BJS runs. Keep this self-contained so
# step3 does not implicitly depend on step1 source order.

panel_is_balanced <- function(df, id_var, time_var) {
  n_periods <- length(unique(df[[time_var]]))
  obs_per_unit <- table(df[[id_var]])
  all(obs_per_unit == n_periods)
}

# ## VCOV diagnostics
VCOV_PSD_REL_TOL <- 1e-8  # relative to the largest absolute eigenvalue
check_vcov_psd <- function(V) {
  if (is.null(V) || any(!is.finite(V))) {
    return(list(psd = FALSE, min_eig = NA_real_, note = "VCOV contains non-finite entries"))
  }
  eig <- tryCatch(eigen(V, symmetric = TRUE, only.values = TRUE)$values,
                  error = function(e) NULL)
  if (is.null(eig)) return(list(psd = FALSE, min_eig = NA_real_, note = "eigen() failed"))
  min_eig <- min(eig)
  # Tolerance is relative to the matrix scale: an absolute cutoff would flag
  # large-scale matrices as non-PSD from rounding alone and pass tiny-scale
  # matrices that are genuinely indefinite.
  tol <- VCOV_PSD_REL_TOL * max(abs(eig), 0)
  list(psd = min_eig >= -tol, min_eig = as.numeric(min_eig),
       note = if (min_eig < -tol) "VCOV has negative eigenvalue" else "OK")
}

# ## Envelope builders
make_overall <- function(att, se, alpha = 0.05) {
  if (is.null(att) || !is.finite(att)) {
    return(list(att = NA_real_, se = NA_real_,
                ci_lower = NA_real_, ci_upper = NA_real_, pvalue = NA_real_))
  }
  if (is.null(se) || !is.finite(se) || se <= 0) {
    return(list(att = as.numeric(att), se = NA_real_,
                ci_lower = NA_real_, ci_upper = NA_real_, pvalue = NA_real_))
  }
  z <- stats::qnorm(1 - alpha / 2)
  list(
    att      = as.numeric(att),
    se       = as.numeric(se),
    ci_lower = as.numeric(att - z * se),
    ci_upper = as.numeric(att + z * se),
    pvalue   = as.numeric(2 * (1 - stats::pnorm(abs(att / se))))
  )
}

make_event_rows <- function(event_time, estimate, se, alpha = 0.05,
                            crit = NULL, reference = NULL) {
  n <- length(event_time)
  if (n == 0) return(list())
  z <- if (!is.null(crit) && is.finite(crit) && crit > 0) crit else stats::qnorm(1 - alpha / 2)
  out <- vector("list", n)
  for (i in seq_len(n)) {
    e  <- event_time[i]
    b  <- estimate[i]
    s  <- if (i <= length(se)) se[i] else NA_real_
    lo <- if (is.finite(s) && s > 0) b - z * s else NA_real_
    hi <- if (is.finite(s) && s > 0) b + z * s else NA_real_
    row <- list(
      event_time = as.integer(e),
      estimate   = as.numeric(b),
      se         = if (is.finite(s)) as.numeric(s) else NA_real_,
      ci_lower   = as.numeric(lo),
      ci_upper   = as.numeric(hi)
    )
    if (!is.null(reference)) row$is_reference <- isTRUE(e %in% reference)
    out[[i]] <- row
  }
  out
}

# ## fixest / sunab VCOV extraction
# Shared helper for SA (est_sa) and extract_event_study.fixest. Returns a
# structured record instead of silently degrading, so callers can decide
# whether to warn, fail, or surface a flag downstream.
#
# did2s models expose the full event-time covariance directly via vcov().
# Match its names explicitly; the private sunab helper is only for SA.
#
# `is_fallback` is TRUE whenever the returned V is diag(se^2) rather than the
# matched event-time VCOV; downstream HonestDiD/pretrends consumers MUST
# treat that as an ignore-off-diagonal approximation.

is_did2s_fixest_model <- function(model) {
  nms <- tryCatch(names(stats::coef(model)), error = function(e) character())
  any(grepl("^\\.did2s_rel::", nms))
}

extract_sunab_vcov <- function(model, expected_len, coef_names = NULL) {
  if (is_did2s_fixest_model(model)) {
    if (is.null(coef_names)) {
      nms <- names(stats::coef(model))
      coef_names <- nms[!is.na(parse_event_times(nms))]
    }
    V <- tryCatch(stats::vcov(model), error = function(e) NULL)
    if (length(coef_names) != expected_len || anyDuplicated(coef_names) ||
        !is.matrix(V) || !is.numeric(V) ||
        is.null(rownames(V)) || is.null(colnames(V)) ||
        anyDuplicated(rownames(V)) || anyDuplicated(colnames(V)) ||
        !all(coef_names %in% rownames(V)) || !all(coef_names %in% colnames(V))) {
      stop("did2s covariance cannot be matched to the event-study coefficient names.", call. = FALSE)
    }
    V <- V[coef_names, coef_names, drop = FALSE]
    if (any(!is.finite(V)) || !isSymmetric(unname(V), tol = 1e-8)) {
      stop("did2s matched event-study covariance must be finite and symmetric.", call. = FALSE)
    }
    return(list(V = V, is_fallback = FALSE, reason = NA_character_,
                message = NA_character_))
  }

  if (requireNamespace("HonestDiD", quietly = TRUE)) {
    bv <- tryCatch(HonestDiD:::sunab_beta_vcv(model), error = function(e) NULL)
    if (!is.null(bv) && is.matrix(bv$sigma) &&
        nrow(as.matrix(bv$sigma)) == expected_len) {
      return(list(V = as.matrix(bv$sigma), is_fallback = FALSE,
                  reason = NA_character_, message = NA_character_))
    }
  }

  # Fallback: diag(se^2). This is a real degradation for SA — off-diagonal
  # covariance is zeroed out, so overall SEs and downstream HonestDiD results
  # based on this sigma will be wrong. Callers must surface a warning.
  se <- tryCatch(fixest::se(model), error = function(e) NULL)
  V <- if (!is.null(se) && length(se) == expected_len) {
    diag(as.numeric(se)^2)
  } else {
    diag(expected_len)
  }
  list(V = V, is_fallback = TRUE, reason = "sunab_beta_vcv_unavailable",
       message = "HonestDiD:::sunab_beta_vcv unavailable or dim-mismatched; sigma is diag(se^2). Overall SE and downstream HonestDiD/pretrends results will ignore off-diagonal covariance.")
}

# ## Event-time name parsing
# Parses the integer relative-time from estimator-specific coefficient / term
# names. Handles:
#   * fixest sunab:  "year::-4", "year::0"                  (anchored after "::")
#   * did2s:         ".did2s_rel::-4", ".did2s_rel::0"      (anchored after "::")
#   * didimputation: "-4", "0", "1"                         (whole-string int)
# A generic regex like "-?[0-9]+" was too loose — a time-variable name that
# contains digits (e.g. "cohort_2012") would return the wrong match.

parse_event_times <- function(nms) {
  # Primary: capture the signed integer at the END of the name after "::", so
  # covariate-by-time terms such as "year::2004:lpop" are not read as event times.
  m <- regmatches(nms, regexec("::(-?[0-9]+)$", nms, perl = TRUE))
  out <- vapply(m, function(x) {
    if (length(x) >= 2) suppressWarnings(as.integer(x[[2]])) else NA_integer_
  }, integer(1))

  # Fallback: whole-string integer (BJS term column).
  needs_fallback <- is.na(out)
  if (any(needs_fallback)) {
    whole <- suppressWarnings(as.integer(
      regmatches(nms[needs_fallback],
                 regexpr("^-?[0-9]+$", nms[needs_fallback]))
    ))
    # regmatches returns a shorter vector when some don't match; align by name.
    matches <- regexpr("^-?[0-9]+$", nms[needs_fallback]) != -1
    filled <- rep(NA_integer_, sum(needs_fallback))
    if (any(matches)) filled[matches] <- whole
    out[needs_fallback] <- filled
  }

  out
}

trim_event_window <- function(event_time, min_e, max_e) {
  keep <- rep(TRUE, length(event_time))
  if (!is.null(min_e)) keep <- keep & event_time >= as.numeric(min_e)
  if (!is.null(max_e)) keep <- keep & event_time <= as.numeric(max_e)
  keep
}

envelope <- function(handle_id, overall, event_study, metadata) {
  if (exists("did_estimator_provenance", mode = "function")) {
    metadata$packages <- did_estimator_provenance(metadata$estimator)
  }
  out <- list(
    handle      = handle_id,
    overall     = overall,
    event_study = event_study,
    metadata    = metadata
  )
  if (!is.null(metadata$ci_type)) out$ci_type <- metadata$ci_type
  out
}

# ## Seeds, unit IDs, covariates

# Documented default used whenever a request carries no `seed`; reported back
# as `seed_used` so any bootstrap result can be reproduced.
DID_DEFAULT_SEED <- 20260101L

resolve_seed <- function(params) {
  seed <- params$seed
  if (is.null(seed)) return(DID_DEFAULT_SEED)
  if (length(seed) != 1L || !is.numeric(seed) || !is.finite(seed) ||
      seed != round(seed)) {
    stop("seed must be a single integer.", call. = FALSE)
  }
  as.integer(seed)
}

# Evaluate `expr` with a fixed RNG seed and restore the caller's RNG state
# afterwards, so one request's seed never leaks into another.
with_seed <- function(seed, expr) {
  had_seed <- exists(".Random.seed", envir = globalenv(), inherits = FALSE)
  if (had_seed) old <- get(".Random.seed", envir = globalenv())
  on.exit({
    if (had_seed) assign(".Random.seed", old, envir = globalenv())
    else if (exists(".Random.seed", envir = globalenv(), inherits = FALSE))
      rm(".Random.seed", envir = globalenv())
  }, add = TRUE)
  set.seed(seed)
  force(expr)
}

# Integer-encode non-numeric unit IDs (character / factor) in first-appearance
# order and keep the mapping on the returned data.frame (attribute
# "did_id_map": data.frame(id_code, original)). Numeric IDs and already
# encoded panels are returned unchanged. The input is never modified.
encode_unit_ids <- function(df, id_var) {
  if (!id_var %in% names(df)) {
    stop(sprintf("unit id column '%s' not found in panel.", id_var), call. = FALSE)
  }
  ids <- df[[id_var]]
  if (is.numeric(ids) || !is.null(attr(df, "did_id_map"))) return(df)
  original <- as.character(ids)
  if (anyNA(original)) {
    stop(sprintf("unit id column '%s' contains missing values.", id_var), call. = FALSE)
  }
  levels_in_order <- unique(original)
  out <- df
  out[[id_var]] <- match(original, levels_in_order)
  attr(out, "did_id_map") <- data.frame(
    id_code = seq_along(levels_in_order), original = levels_in_order,
    stringsAsFactors = FALSE)
  out
}

# Split covariates into time-varying (vary within some unit) and
# time-invariant (constant within every unit).
classify_covariates <- function(df, id_var, covariates) {
  covariates <- as.character(unlist(covariates))
  missing <- setdiff(covariates, names(df))
  if (length(missing) > 0) {
    stop(sprintf("xformla_vars not found in panel: %s", paste(missing, collapse = ", ")),
         call. = FALSE)
  }
  varies <- vapply(covariates, function(v) {
    x <- df[[v]]
    any(vapply(split(x, df[[id_var]]), function(z) length(unique(z)) > 1L, logical(1)))
  }, logical(1))
  list(time_varying = covariates[varies], time_invariant = covariates[!varies])
}

# RHS terms for a unit + time fixed-effect model. Time-varying covariates enter
# directly; time-invariant ones are interacted with time (reference = first
# period) because a linear term is absorbed by the unit fixed effects.
covariate_terms <- function(df, id_var, time_var, covariates) {
  cls <- classify_covariates(df, id_var, covariates)
  first_time <- min(df[[time_var]], na.rm = TRUE)
  interacted <- sprintf("i(%s, %s, ref = %s)", time_var, cls$time_invariant,
                        format(first_time, scientific = FALSE))
  list(terms = c(cls$time_varying, interacted),
       time_varying = cls$time_varying, time_invariant = cls$time_invariant)
}

covariate_treatment <- function(method, terms = NULL, note = NULL) {
  list(
    method                = method,
    time_varying          = as.list(terms$time_varying %||% character()),
    time_invariant_x_time = as.list(terms$time_invariant %||% character()),
    note                  = note %||% NA_character_
  )
}

# ## Review-fix helpers

# Pre-period coefficients of did2s and staggered are not comparable placebo
# estimates: did2s fits the first stage on the pre-treatment observations of
# the same units (so pre-period residuals are mechanically small), and
# staggered reports efficient-weighted contrasts rather than the g-1 baseline
# 2x2 contrasts. Shown on the estimate metadata and when the event study is
# extracted for Steps 4-5.
pre_period_caveat <- function(estimator) {
  if (!estimator %in% c("did2s", "staggered")) return(character())
  sprintf(
    "%s pre-period coefficients are not comparable placebo estimates (%s). Pre-trend power and HonestDiD results built on them should be read with caution; prefer cs or sa for Steps 4-5.",
    estimator,
    if (identical(estimator, "did2s"))
      "the first stage uses the same units' pre-treatment observations, so pre-period residuals are mechanically small"
    else "staggered uses efficient-weighted contrasts under random timing, not the g-1 baseline 2x2 contrasts")
}

# Message when a fitted fixest model dropped collinear coefficients; character()
# otherwise. Accepts any object with a `collin.var` element.
collinearity_warning <- function(model, label) {
  cv <- tryCatch(model$collin.var, error = function(e) NULL)
  if (is.null(cv) || length(cv) == 0) return(character())
  sprintf("%s: fixest dropped %d collinear coefficient(s): %s. The overall ATT and event study are based on the remaining coefficients.",
          label, length(cv), paste(utils::head(cv, 6), collapse = ", "))
}

# Units whose first treatment period is at or before the first observed period
# (no untreated outcome). Never-treated codings (0 / NA / Inf / recorded
# sentinel) are never counted.
always_treated_rows <- function(df, time_var, gname) {
  g <- df[[gname]]
  t <- df[[time_var]]
  never <- never_treated_rows(df, gname)
  !never & is.finite(g) & g <= min(t, na.rm = TRUE)
}

# ## Clusters and event-time composition
# Counts the clusters behind an estimate, and the treated cohorts, units and
# clusters behind each event time. Standard errors that cluster above the unit
# rest on the number of treated clusters, not units: with few of them,
# cluster-robust and bootstrap standard errors can be too small (Conley and
# Taber 2011; MacKinnon and Webb 2017).

FEW_TREATED_CLUSTERS <- 10L

# The cluster variable an estimate uses: the request's, else the unit id.
# NULL when the column is missing (the estimator reports that error itself).
resolve_cluster_var <- function(df, schema, params) {
  cluster_var <- params$cluster_var
  if (is.null(cluster_var) || !nzchar(cluster_var)) cluster_var <- schema$id_var
  if (cluster_var %in% names(df)) cluster_var else NULL
}

# One row per unit: its id, cluster and first treatment period (NA if never treated).
unit_cluster_table <- function(df, schema, cluster_var) {
  first <- !duplicated(df[[schema$id_var]])
  never <- never_treated_rows(df, schema$treat_timing_var)
  timing <- suppressWarnings(as.numeric(df[[schema$treat_timing_var]]))
  data.frame(
    id      = as.character(df[[schema$id_var]][first]),
    cluster = as.character(df[[cluster_var]][first]),
    g       = ifelse(never, NA_real_, timing)[first],
    stringsAsFactors = FALSE
  )
}

# ## The estimator's own sample
# did and staggered are given the whole panel and leave part of it out (units
# not observed in every period they use, cohorts they cannot estimate). Their
# wrappers pass the rows they used to the metadata (event-time composition,
# cluster counts, n_units), and this warning says how many units were left out.
sample_units_warning <- function(label, n_used, n_total, why) {
  if (n_used >= n_total) return(character())
  sprintf("%s estimated on %d of the %d units: %s", label, n_used, n_total, why)
}

# TRUE for the rows of `df` whose (id, time) pair appears in `used`.
rows_in_sample <- function(df, used, id_var, time_var) {
  key <- function(d) paste(as.numeric(d[[id_var]]), as.numeric(d[[time_var]]), sep = "|")
  key(df) %in% key(used)
}

cluster_summary <- function(df, schema, cluster_var) {
  units <- unit_cluster_table(df, schema, cluster_var)
  treated <- !is.na(units$g)
  cohorts <- sort(unique(units$g[treated]))
  n_clusters <- length(unique(units$cluster))
  list(
    var                        = cluster_var,
    unit_level                 = n_clusters == nrow(units),
    n_clusters                 = n_clusters,
    n_treated_clusters         = length(unique(units$cluster[treated])),
    n_never_treated_clusters   = length(unique(units$cluster[!treated])),
    treated_clusters_by_cohort = lapply(cohorts, function(g) list(
      cohort = g, n_clusters = length(unique(units$cluster[treated & units$g == g]))))
  )
}

# The treated rows of an estimator's sample (with an outcome, when
# `outcome_var` is given): unit id, cohort g, cluster and event time e = t - g.
treated_event_rows <- function(df, schema, cluster_var, outcome_var = NULL) {
  units <- unit_cluster_table(df, schema, cluster_var)
  observed <- if (!is.null(outcome_var) && outcome_var %in% names(df)) {
    !is.na(df[[outcome_var]])
  } else {
    rep(TRUE, nrow(df))
  }
  id <- as.character(df[[schema$id_var]])[observed]
  g <- unname(setNames(units$g, units$id)[id])
  e <- suppressWarnings(as.numeric(df[[schema$time_var]]))[observed] - g
  treated <- !is.na(e)
  data.frame(id = id[treated], g = g[treated], e = e[treated],
             cluster = unname(setNames(units$cluster, units$id)[id[treated]]),
             stringsAsFactors = FALSE)
}

# For each event time e, the treated units observed in period g + e, with their
# cohorts and clusters. `rows` come from treated_event_rows.
composition_at <- function(rows, event_times) {
  lapply(sort(unique(as.numeric(event_times))), function(e) {
    at <- rows$e == e
    list(event_time = e, cohorts = as.list(sort(unique(rows$g[at]))),
         n_treated_units = length(unique(rows$id[at])),
         n_treated_clusters = length(unique(rows$cluster[at])))
  })
}

# `df` is the estimator's own sample.
event_composition <- function(df, schema, cluster_var, event_times, outcome_var = NULL) {
  composition_at(treated_event_rows(df, schema, cluster_var, outcome_var), event_times)
}

# Non-reference event times of a standardized event study.
estimated_event_times <- function(event_study) {
  rows <- Filter(function(r) !isTRUE(r$is_reference), event_study %||% list())
  vapply(rows, function(r) as.numeric(r$event_time), numeric(1))
}

cluster_notes <- function(clusters, composition, estimator) {
  what <- if (isTRUE(clusters$unit_level)) "treated units"
          else sprintf("treated clusters of %s", clusters$var)
  notes <- character()
  if (clusters$n_treated_clusters < FEW_TREATED_CLUSTERS) {
    notes <- c(notes, sprintf(
      "Only %d %s: with fewer than %d, cluster-robust and bootstrap standard errors can be too small (Conley and Taber 2011; MacKinnon and Webb 2017).",
      clusters$n_treated_clusters, what, FEW_TREATED_CLUSTERS))
  }
  thin <- Filter(function(r) r$n_treated_clusters < FEW_TREATED_CLUSTERS, composition)
  if (length(thin) > 0 && clusters$n_treated_clusters >= FEW_TREATED_CLUSTERS) {
    counts <- vapply(thin, function(r) sprintf("e = %s: %d", format(r$event_time), r$n_treated_clusters),
                     character(1))
    notes <- c(notes, sprintf(
      "Some event times rest on fewer than %d %s (%s), so their standard errors, and averages that include them, are less reliable.",
      FEW_TREATED_CLUSTERS, what, paste(counts, collapse = "; ")))
  }
  if (identical(estimator, "staggered") && !isTRUE(clusters$unit_level)) {
    notes <- c(notes, sprintf(
      "staggered cannot cluster: its standard errors treat units as independent, so they ignore the grouping by %s.",
      clusters$var))
  }
  notes
}

# Adds the cluster summary, the event-time composition and their notes to an
# estimate's metadata. Returns the envelope unchanged when the cluster column
# is missing.
with_cluster_metadata <- function(std, df, schema, params, estimator) {
  cluster_var <- resolve_cluster_var(df, schema, params)
  if (is.null(cluster_var)) return(std)
  md <- std$metadata
  clusters <- cluster_summary(df, schema, cluster_var)
  clusters$applied <- !identical(md$clustering_applied, FALSE) &&
    !(identical(estimator, "staggered") && !clusters$unit_level)
  clusters$few_threshold <- FEW_TREATED_CLUSTERS
  rows <- treated_event_rows(df, schema, cluster_var, params$outcome_var)
  composition <- composition_at(rows, estimated_event_times(std$event_study))
  md$clusters <- clusters
  md$event_composition <- composition
  # Every e >= 0 the sample observes, whether or not an event window (max_e)
  # kept it: Step 5 uses it to tell when a target leaves event times out.
  md$observed_post_event_times <- as.list(sort(unique(rows$e[rows$e >= 0])))
  md$reliability_notes <- c(as.list(md$reliability_notes),
                            as.list(cluster_notes(clusters, composition, estimator)))
  std$metadata <- md
  std
}
