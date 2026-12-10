# ## Contents
# - [Formatting helpers](#formatting-helpers)
# - [Estimators and estimands](#estimators-and-estimands)
# - [Estimator comparison](#estimator-comparison)
# - [Per-object renderers](#per-object-renderers)
# - [Summary, figures and appendix](#summary-figures-and-appendix)
# - [Dispatch](#dispatch)
#
# ============================================================================
# did-mcp — did_report: narrative markdown summary
# ============================================================================
# Walks the R-side object store and writes a markdown report: a summary first
# (design, main estimate and its estimand, clustering, pre-trend power,
# sensitivity, cautions), then one section per step, the figures, and the
# session's object handles in an appendix. Each block is optional; steps the
# session has not run are skipped.
#
# Output path is did_output_dir("did-mcp-reports")/<handle_id>.md (the
# per-session DID_MCP_OUTPUT_DIR, which outlives workers). The tool registers
# a `report` handle whose schema carries the on-disk path.
# ============================================================================

# ## Formatting helpers

md_escape <- function(s) gsub("\\|", "\\\\|", as.character(s))

# Significant-digit formatting: "%.4f" prints 4.6e-5 as 0.0000, so numbers in
# the report use `format(x, digits = REPORT_DIGITS)` instead.
REPORT_DIGITS <- 4L

fmt_num <- function(x, digits = REPORT_DIGITS) {
  x <- suppressWarnings(as.numeric(x))
  vapply(x, function(v) {
    if (length(v) == 0 || is.na(v)) "NA" else format(v, digits = digits)
  }, character(1))
}

# Breakdown values are rounded down to 3 decimals: the robust interval excludes
# zero at every value up to the breakdown, so rounding up would overstate it.
# Rounds down to 3 decimals (2 significant digits below 0.01, so a small
# breakdown does not print as 0). The 1e-9 absorbs binary error: 4.007 * 1000
# is 4006.9999999999995 in floating point.
fmt_floor3 <- function(x) {
  x <- as.numeric(x)
  if (length(x) != 1L || !is.finite(x)) return(format(x))
  digits <- if (x > 0 && x < 0.01) 1L - as.integer(floor(log10(x))) else 3L
  floored <- floor(x * 10^digits + 1e-9) / 10^digits
  # Fixed notation (format() would print 3e-04), without trailing zeros.
  sub("\\.$", "", sub("0+$", "", formatC(floored, format = "f", digits = digits)))
}

handle_line <- function(id) sprintf("_handle `%s`_", id)

bullets <- function(xs) {
  xs <- unique(as.character(unlist(xs)))
  xs <- xs[nzchar(xs)]
  if (length(xs) == 0) return(character())
  paste0("- ", xs)
}

block <- function(...) paste0(paste(c(...), collapse = "\n"), "\n")

# ## Estimators and estimands

ESTIMATOR_LABELS <- c(
  cs        = "Callaway–Sant'Anna",
  sa        = "Sun–Abraham",
  bjs       = "Imputation (Borusyak–Jaravel–Spiess)",
  did2s     = "Two-stage DiD (Gardner)",
  staggered = "Roth–Sant'Anna (staggered)",
  drdid     = "Doubly robust DiD (two periods)"
)

# What each estimator's overall ATT averages. In a balanced panel the five
# staggered estimators target the same quantity and differ in comparison
# groups and in how they estimate untreated outcomes.
ESTIMANDS <- c(
  cs        = "the average effect over treated unit-periods (did's simple aggregation: each post-treatment cohort-period cell weighted by cohort size)",
  sa        = "the average effect over treated unit-periods (fixest's ATT aggregation of the cohort-period effects)",
  bjs       = "the average effect over treated unit-periods (the imputation estimator's static ATT)",
  did2s     = "the average effect over treated unit-periods (the two-stage static ATT)",
  staggered = "the average effect over treated unit-periods (staggered's simple estimand: cohort-period effects weighted by cohort size)",
  drdid     = "the average effect on the treated in the post period (two periods)"
)

COMPARISON_LABELS <- c(
  nevertreated        = "never-treated units",
  notyettreated       = "not-yet-treated units",
  last_treated_cohort = "the last-treated cohort, before its treatment"
)

lookup <- function(table, key, fallback = key) {
  if (is.character(key) && length(key) == 1L && key %in% names(table)) unname(table[[key]]) else fallback
}

estimator_label <- function(code) lookup(ESTIMATOR_LABELS, code %||% "?")
estimand_of <- function(code) lookup(ESTIMANDS, code %||% "?", "the estimator's overall ATT")

clusters_sentence <- function(cl) {
  if (is.null(cl) || is.null(cl$var)) return(NULL)
  applied <- if (identical(cl$applied, FALSE)) " (requested, but this estimator did not apply it)" else ""
  if (isTRUE(cl$unit_level)) {
    return(sprintf("Standard errors cluster by %s, the unit: %d units, %d treated%s.",
                   cl$var, as.integer(cl$n_clusters), as.integer(cl$n_treated_clusters), applied))
  }
  sprintf("Standard errors cluster by %s: %d clusters, %d with treated units%s.",
          cl$var, as.integer(cl$n_clusters), as.integer(cl$n_treated_clusters), applied)
}

# ## Estimator comparison
# When several estimates are in the session, compare their overall ATTs:
# median, dispersion and sign flips. This surfaces cases like divorce laws,
# where cs/sa/bjs/did2s cluster negative but staggered returns positive.

extract_overall_att <- function(obj) {
  # Prefer the overall ATT the estimate tool returned (see run_estimator).
  stored_att <- attr(obj, "did_envelope")$overall$att
  if (is.numeric(stored_att) && length(stored_att) == 1L) return(as.numeric(stored_att))
  tryCatch({
    if (inherits(obj, "MP") && requireNamespace("did", quietly = TRUE)) {
      as.numeric(did::aggte(obj, type = "simple")$overall.att)
    } else if (inherits(obj, "fixest")) {
      ct <- tryCatch(summary(obj, agg = "att")$coeftable, error = function(e) NULL)
      if (!is.null(ct) && "ATT" %in% rownames(ct)) as.numeric(ct["ATT", 1]) else NA_real_
    } else if (inherits(obj, "staggered_combined") && !is.null(obj$simple)) {
      as.numeric(obj$simple$estimate)
    } else if (inherits(obj, "drdid")) {
      as.numeric(obj$ATT)
    } else if (inherits(obj, "did_imputation_result")) {
      df <- as.data.frame(obj)
      if ("estimate" %in% names(df)) mean(as.numeric(df$estimate), na.rm = TRUE) else NA_real_
    } else {
      NA_real_
    }
  }, error = function(e) NA_real_)
}

estimator_name_of <- function(obj) {
  # The estimate tool records the estimator; the class alone cannot tell sa
  # from did2s (both fixest).
  stored <- attr(obj, "did_envelope")$metadata$estimator
  if (is.character(stored) && length(stored) == 1L && nzchar(stored)) return(stored)
  if (inherits(obj, "MP")) return("cs")
  if (inherits(obj, "fixest")) return("sa")
  if (inherits(obj, "staggered_combined")) return("staggered")
  if (inherits(obj, "drdid")) return("drdid")
  if (inherits(obj, "did_imputation_result")) return("bjs")
  paste(class(obj), collapse = "/")
}

render_estimator_agreement <- function(estimate_items) {
  if (length(estimate_items) < 2) return("")
  rows <- lapply(estimate_items, function(it) {
    md <- attr(it$obj, "did_envelope")$metadata
    list(est = estimator_name_of(it$obj), att = extract_overall_att(it$obj),
         comparison = lookup(COMPARISON_LABELS, md$control_group %||% "", md$control_group %||% "—"))
  })
  atts <- vapply(rows, function(r) r$att, numeric(1))
  finite_atts <- atts[is.finite(atts)]
  if (length(finite_atts) < 2) return("")

  med <- median(finite_atts)
  std <- sd(finite_atts)
  rng <- range(finite_atts)
  n_pos <- sum(finite_atts > 0)
  n_neg <- sum(finite_atts < 0)
  dispersion_flag <- abs(med) > 0 && std > 0.5 * abs(med)
  sign_flip       <- n_pos > 0 && n_neg > 0

  table_rows <- vapply(rows, function(r) sprintf("| %s | %s | %s |", estimator_label(r$est),
                                                 r$comparison, fmt_num(r$att)), character(1))
  stats <- sprintf("Median %s, standard deviation %s, range [%s, %s]; %d positive, %d negative.",
                   fmt_num(med), fmt_num(std), fmt_num(rng[1]), fmt_num(rng[2]), n_pos, n_neg)
  verdict <- if (dispersion_flag || sign_flip) {
    reasons <- c(if (sign_flip) "sign flip across estimators",
                 if (dispersion_flag) sprintf("standard deviation %s exceeds half of |median| (%s)",
                                              fmt_num(std), fmt_num(abs(med))))
    paste0("> **DISAGREEMENT**: ", paste(reasons, collapse = "; "),
           ". Inspect each estimator's event study before treating any single ATT as definitive.")
  } else {
    paste0("> Same sign, and dispersion below half the median. The estimators target the same average ",
           "but differ in comparison groups and in how they estimate untreated outcomes, so agreement ",
           "shows the answer does not hinge on those choices. It is not independent confirmation: every ",
           "estimator uses the same data and relies on parallel trends.")
  }
  block("### Estimator comparison", "", "| Estimator | Comparison group | Overall ATT |",
        "|---|---|---:|", table_rows, "", stats, "", verdict, "")
}

# ## Per-object renderers

render_panel <- function(obj, id) {
  sprintf("%d rows; columns %s", nrow(obj), paste(names(obj), collapse = ", "))
}

render_design_profile <- function(obj, id) {
  cohorts <- paste(obj$cohort_dates, collapse = ", ")
  levels <- obj$assignment_levels
  block(
    "### Design", handle_line(id), "",
    sprintf("- timing: %s; route: %s", obj$timing, obj$route),
    sprintf("- %d units, %d periods; treatment cohorts: %s", as.integer(obj$n_units),
            as.integer(obj$n_periods), if (nzchar(cohorts)) cohorts else "—"),
    sprintf("- ever treated: %d; never treated: %d", as.integer(obj$ever_treated),
            as.integer(obj$never_treated)),
    sprintf("- balanced: %s; absorbing: %s", isTRUE(obj$is_balanced), isTRUE(obj$is_absorbing)),
    if (length(levels) > 0) paste0("- assignment level: ", assignment_level_note(levels))
  )
}

render_twfe_diagnostic <- function(obj, id) {
  w <- obj$weights
  b <- obj$bacon
  bacon_line <- if (is.null(b)) "- Goodman-Bacon decomposition: skipped" else sprintf(
    "- Goodman-Bacon decomposition: forbidden comparisons (later- vs earlier- or always-treated units) carry %s%% of the TWFE weight (%s); TWFE β = %s across %d 2×2 comparisons",
    fmt_num(b$forbidden_weight_pct, 3), b$severity, fmt_num(b$overall_estimate), as.integer(b$n_pairs))
  weights_line <- if (is.null(w)) "- TwoWayFEWeights: skipped" else {
    negative_sum <- -abs(w$negative_weight_sum %||% w$sum_negative %||% NA_real_)
    sprintf(paste0("- TwoWayFEWeights (%s): %s of %s treated cells get negative weights (%s%%); ",
                   "negative weights sum to %s; σ_fe/|β| = %s; TWFE β = %s"),
            w$severity, format(w$n_negative %||% NA_integer_),
            format((w$n_positive %||% NA_integer_) + (w$n_negative %||% NA_integer_)),
            fmt_num(w$negative_cell_share_pct %||% NA_real_, 3), fmt_num(negative_sum),
            fmt_num(w$sensitivity_ratio %||% NA_real_, 3), fmt_num(w$beta %||% NA_real_))
  }
  block(
    "### TWFE diagnostics", handle_line(id), "",
    paste0("These describe the comparisons a two-way fixed-effects regression makes; they do not ",
           "measure its bias, and they do not test the design."),
    "",
    sprintf("- **overall severity**: %s", obj$overall_severity),
    bacon_line, weights_line,
    sprintf("- recommendation: %s", obj$recommendation)
  )
}

render_estimate <- function(obj, id, handle_obj) {
  # Quote the numbers the estimate tool returned when they were stored with it.
  env <- attr(obj, "did_envelope")
  if (is.list(env) && !is.null(env$overall)) return(render_estimate_envelope(env, id))
  att <- extract_overall_att(obj)
  block(sprintf("### %s", estimator_label(estimator_name_of(obj))), handle_line(id), "",
        sprintf("- overall ATT: %s", fmt_num(att)))
}

event_study_table <- function(es, composition) {
  if (length(es) == 0) return(character())
  comp_by_e <- setNames(composition %||% list(),
                        vapply(composition %||% list(), function(r) format(r$event_time), character(1)))
  has_comp <- length(comp_by_e) > 0
  header <- if (has_comp) c("| Event time | Estimate | SE | Treated cohorts | Treated clusters |",
                            "|---:|---:|---:|---|---:|")
            else c("| Event time | Estimate | SE |", "|---:|---:|---:|")
  rows <- vapply(es, function(r) {
    e <- as.numeric(r$event_time)
    est <- if (isTRUE(r$is_reference)) "0 (reference)" else fmt_num(r$estimate)
    se <- if (isTRUE(r$is_reference)) "" else fmt_num(r$se)
    if (!has_comp) return(sprintf("| %s | %s | %s |", format(e), est, se))
    cr <- comp_by_e[[format(e)]]
    sprintf("| %s | %s | %s | %s | %s |", format(e), est, se,
            if (is.null(cr)) "" else paste(unlist(cr$cohorts), collapse = ", "),
            if (is.null(cr)) "" else format(cr$n_treated_clusters))
  }, character(1))
  c("", "Event study:", "", header, rows)
}

render_estimate_envelope <- function(env, id) {
  ov <- env$overall %||% list()
  md <- env$metadata %||% list()
  code <- md$estimator %||% "?"
  comparison <- md$control_group
  block(
    sprintf("### %s", estimator_label(code)), handle_line(id), "",
    sprintf("- overall ATT: %s (SE %s, 95%% CI [%s, %s])", fmt_num(ov$att %||% NA_real_),
            fmt_num(ov$se %||% NA_real_), fmt_num(ov$ci_lower %||% NA_real_),
            fmt_num(ov$ci_upper %||% NA_real_)),
    sprintf("- estimand: %s", estimand_of(code)),
    if (!is.null(comparison)) sprintf("- comparison group: %s",
                                      lookup(COMPARISON_LABELS, comparison)),
    if (!is.null(md$clusters)) paste0("- ", clusters_sentence(md$clusters)),
    sprintf("- sample: n_obs = %s, n_units = %s, n_cohorts = %s", format(md$n_obs %||% NA_integer_),
            format(md$n_units %||% NA_integer_), format(md$n_cohorts %||% NA_integer_)),
    event_study_table(env$event_study, md$event_composition),
    if (length(c(md$reliability_notes, md$warnings)) > 0) c("", "Notes:", "",
      bullets(c(md$reliability_notes, md$warnings)))
  )
}

render_event_study_handle <- function(obj, id) {
  covariance <- if (isTRUE(obj$sigma_is_diagonal_fallback)) {
    sprintf("diagonal fallback (reason: %s)", obj$fallback_reason %||% "not recorded")
  } else {
    sprintf("full (source: %s)", obj$vcov_source %||% "not recorded")
  }
  block(sprintf("### Event study for Steps 4 and 5 (%s)", estimator_label(obj$estimator %||% "?")),
        handle_line(id), "",
        sprintf("- event times: %s; reference period: %s", paste(obj$tVec, collapse = ", "),
                format(obj$reference_period %||% -1L)),
        sprintf("- covariance: %s", covariance))
}

# "t + 1" for reference period -1, "t" for 0, "t - 2" for 2.
trend_term <- function(ref) {
  ref <- suppressWarnings(as.numeric(ref))
  if (length(ref) != 1L || is.na(ref) || ref == 0) return("t")
  if (ref < 0) sprintf("(t + %s)", format(-ref)) else sprintf("(t - %s)", format(ref))
}

TARGET_NAMES <- c(overall_att = "the overall ATT", post_average = "the average post-period effect",
                  first_post = "the first post-period effect")

# "; if the trend continued after treatment, it would bias the overall ATT by
# 0.009 (23% of its estimate)", or "" when the power result has no target.
bias_clause <- function(s, target) {
  if (is.null(target) || !is.numeric(s$implied_bias) || !is.finite(s$implied_bias)) return("")
  share <- if (is.numeric(s$bias_ratio) && is.finite(s$bias_ratio)) {
    sprintf(" (%s%% of its estimate)", format(round(100 * s$bias_ratio)))
  } else ""
  sprintf("; if the trend continued after treatment, it would bias %s by %s%s",
          lookup(TARGET_NAMES, target$target %||% "custom", "the target"), fmt_num(s$implied_bias), share)
}

render_power_result <- function(obj, id) {
  slopes <- vapply(obj$detectable_slopes, function(s) sprintf(
    "- detectable slope at power = %.2f: %s per period%s", s$target_power, fmt_num(s$slope),
    bias_clause(s, obj$target)), character(1))
  block("### Pre-trend power", handle_line(id), "",
        sprintf("- reference period: %s; hypothesized trend = slope × %s, in outcome units",
                format(obj$reference_period), trend_term(obj$reference_period)),
        slopes)
}

# One-line statement of the breakdown value, honouring the three cases:
# original CI covers 0 (0), all tested M exclude 0 ("at least"), or exact.
describe_breakdown <- function(obj) {
  m_col <- obj$m_col %||% "Mbar"
  if (identical(obj$significant_original, FALSE)) {
    return("0 (the original CI already covers zero)")
  }
  bd <- obj$breakdown_M
  if (is.null(bd) || !is.finite(bd)) return("not available")
  if (isTRUE(obj$breakdown_censored)) {
    return(sprintf("at least %s (every tested %s still excludes zero; the true breakdown is above the grid)",
                   fmt_floor3(bd), m_col))
  }
  sprintf("%s (rounded down)", fmt_floor3(bd))
}

render_honest_result <- function(obj, id) {
  m_col <- obj$m_col %||% "Mbar"
  orig <- obj$original
  robust <- as.data.frame(obj$robust)
  robust_rows <- vapply(seq_len(nrow(robust)), function(i) sprintf(
    "| %s | %s | %s |", format(robust[[m_col]][i], digits = 3), fmt_num(robust$lb[i]),
    fmt_num(robust$ub[i])), character(1))
  block(
    sprintf("### HonestDiD sensitivity (%s)", gsub("_", " ", obj$method %||% "")), handle_line(id), "",
    sprintf("- HonestDiD target: %s",
            obj$target_label %||% "first post-period effect (HonestDiD default; target not recorded)"),
    if (!is.null(obj$target_estimate)) sprintf("- target estimate: %s%s", fmt_num(obj$target_estimate),
      if (is.null(obj$target_se)) "" else sprintf(
        " (SE %s from the event-study covariance, with the target weights held fixed)",
        fmt_num(obj$target_se))),
    if (!is.null(orig) && !is.null(orig$lb)) sprintf("- original (non-robust) 95%% CI: [%s, %s]",
                                                     fmt_num(orig$lb), fmt_num(orig$ub)),
    sprintf("- breakdown %s: %s. Definition: the largest tested %s whose robust CI still excludes zero.",
            m_col, describe_breakdown(obj), m_col),
    sprintf("- n_pre = %d, n_post = %d", as.integer(obj$n_pre), as.integer(obj$n_post)),
    "", sprintf("| %s | Robust lower | Robust upper |", m_col), "|---:|---:|---:|", robust_rows,
    if (length(obj$notes) > 0) c("", "Notes:", "", bullets(obj$notes))
  )
}

# ## Summary, figures and appendix

report_header <- function(time = Sys.time()) {
  block("# Difference-in-differences report", "",
        sprintf(paste0("Generated %s. The summary comes first; the sections then follow the five ",
                       "steps, and the session's object handles are listed at the end."),
                format(time, "%Y-%m-%d %H:%M")),
        "", "---", "")
}

items_of_kind <- function(items, kind) Filter(function(x) identical(x$kind, kind), items)

primary_estimate <- function(estimates) {
  if (length(estimates) == 0) return(NULL)
  codes <- vapply(estimates, function(x) estimator_name_of(x$obj), character(1))
  if ("cs" %in% codes) estimates[[which(codes == "cs")[1]]] else estimates[[1]]
}

summary_design <- function(profile) {
  if (is.null(profile)) return(NULL)
  p <- profile$obj
  c(sprintf("- **Design**: %s adoption; %d units over %d periods; treatment cohorts %s; %d never-treated units.",
            tolower(p$timing), as.integer(p$n_units), as.integer(p$n_periods),
            paste(p$cohort_dates, collapse = ", "), as.integer(p$never_treated)),
    if (length(p$assignment_levels) > 0) paste0("- **Assignment**: ",
                                                assignment_level_note(p$assignment_levels)))
}

summary_estimate <- function(main) {
  if (is.null(main)) return(NULL)
  env <- attr(main$obj, "did_envelope")
  if (!is.list(env)) return(NULL)
  ov <- env$overall
  code <- env$metadata$estimator %||% "?"
  paste(c(sprintf("- **Main estimate** (%s): overall ATT %s (SE %s, 95%% CI [%s, %s]), %s.",
                  estimator_label(code), fmt_num(ov$att), fmt_num(ov$se), fmt_num(ov$ci_lower),
                  fmt_num(ov$ci_upper), estimand_of(code)),
          clusters_sentence(env$metadata$clusters)), collapse = " ")
}

summary_sensitivity <- function(honest) {
  if (is.null(honest)) return(NULL)
  o <- honest$obj
  estimate <- if (is.null(o$target_estimate)) "" else sprintf(" = %s", fmt_num(o$target_estimate))
  ci <- if (is.null(o$original$lb)) "" else sprintf("; original 95%% CI [%s, %s]",
                                                     fmt_num(o$original$lb), fmt_num(o$original$ub))
  sprintf("- **Sensitivity** (HonestDiD, %s): the %s%s%s; breakdown %s = %s.",
          gsub("_", " ", o$method %||% ""), o$target_label %||% "target", estimate, ci,
          o$m_col %||% "Mbar", describe_breakdown(o))
}

summary_power <- function(power) {
  if (is.null(power)) return(NULL)
  slopes <- power$obj$detectable_slopes
  if (length(slopes) == 0) return(NULL)
  top <- slopes[[which.max(vapply(slopes, function(s) s$target_power, numeric(1)))]]
  sprintf(paste0("- **Pre-trend power** (reference period %s): the pre-test would detect a linear ",
                 "pre-trend of slope %s per period, in outcome units, with %d%% power%s."),
          format(power$obj$reference_period), fmt_num(top$slope), as.integer(round(100 * top$target_power)),
          bias_clause(top, power$obj$target))
}

summary_two_averages <- function(main, honest) {
  if (is.null(main) || is.null(honest)) return(NULL)
  if (!grepl("^average of post-period effects", honest$obj$target_label %||% "")) return(NULL)
  paste0("- **Two averages**: the overall ATT weights each treated unit-period equally, so cohorts ",
         "treated early, with more post-treatment periods, count more. The sensitivity target weights ",
         "each event time equally, and later event times rest on fewer cohorts (see the event-study ",
         "composition in Step 3).")
}

summary_cautions <- function(main, honest) {
  md <- if (is.null(main)) list() else attr(main$obj, "did_envelope")$metadata
  notes <- bullets(c(md$reliability_notes, md$warnings, if (!is.null(honest)) honest$obj$notes))
  if (length(notes) == 0) return(NULL)
  c("", "### Cautions", "", notes)
}

render_summary <- function(items) {
  main <- primary_estimate(items_of_kind(items, "estimate"))
  honest <- items_of_kind(items, "honest_result")
  honest <- if (length(honest) > 0) honest[[1]] else NULL
  power <- items_of_kind(items, "power_result")
  power <- if (length(power) > 0) power[[1]] else NULL
  profile <- items_of_kind(items, "design_profile")
  profile <- if (length(profile) > 0) profile[[1]] else NULL
  lines <- c(summary_design(profile), summary_estimate(main), summary_two_averages(main, honest),
             summary_power(power), summary_sensitivity(honest))
  if (length(lines) == 0) return("")
  block("## Summary", "", lines, summary_cautions(main, honest), "")
}

render_figures <- function(items) {
  plots <- items_of_kind(items, "plot")
  if (length(plots) == 0) return("")
  figures <- vapply(plots, function(it) {
    caption <- it$obj$title %||% sprintf("%s plot", it$obj$kind %||% "")
    sprintf("![%s](%s)\n\n*%s* (handle `%s`)\n", md_escape(caption), it$obj$path, caption, it$id)
  }, character(1))
  block("## Figures", "", figures)
}

render_appendix <- function(items) {
  rows <- vapply(items, function(it) {
    detail <- if (identical(it$kind, "panel")) render_panel(it$obj, it$id) else ""
    sprintf("| `%s` | %s | %s |", it$id, gsub("_", " ", it$kind %||% "unknown"), md_escape(detail))
  }, character(1))
  block("## Session objects", "",
        "Handles let a follow-up tool call or the replay export refer to each result.", "",
        "| Handle | Kind | Details |", "|---|---|---|", rows)
}

# ## Dispatch

STEP_SECTIONS <- c(
  design_profile  = "## 1. Design",
  twfe_diagnostic = "## 2. TWFE diagnostics",
  estimate        = "## 3. Estimates",
  event_study     = "## 3. Estimates",
  power_result    = "## 4. Pre-trend power",
  honest_result   = "## 5. Sensitivity"
)

classify_object <- function(obj, id, handle_types) {
  ty <- handle_types[[id]]
  if (!is.null(ty)) return(ty)
  if (inherits(obj, "twfe_diagnostic_result")) return("twfe_diagnostic")
  if (inherits(obj, "honest_did_result"))      return("honest_result")
  if (inherits(obj, "power_result"))           return("power_result")
  if (inherits(obj, "staggered_combined") || inherits(obj, "MP") || inherits(obj, "fixest") ||
      inherits(obj, "did_imputation_result") || inherits(obj, "drdid")) return("estimate")
  if (inherits(obj, "plot_file")) return("plot")
  if (is.data.frame(obj)) return("panel")
  if (is.list(obj) && !is.null(obj$route) && !is.null(obj$timing)) return("design_profile")
  if (is.list(obj) && !is.null(obj$betahat) && !is.null(obj$tVec)) return("event_study")
  "unknown"
}

render_step_object <- function(it) {
  switch(it$kind,
    "design_profile"  = render_design_profile(it$obj, it$id),
    "twfe_diagnostic" = render_twfe_diagnostic(it$obj, it$id),
    "estimate"        = render_estimate(it$obj, it$id, it$obj),
    "event_study"     = render_event_study_handle(it$obj, it$id),
    "power_result"    = render_power_result(it$obj, it$id),
    "honest_result"   = render_honest_result(it$obj, it$id),
    "")
}

render_steps <- function(items) {
  in_steps <- Filter(function(it) it$kind %in% names(STEP_SECTIONS), items)
  if (length(in_steps) == 0) return("")
  rank <- match(vapply(in_steps, function(it) it$kind, character(1)), names(STEP_SECTIONS))
  in_steps <- in_steps[order(rank, names(in_steps))]
  agreement <- render_estimator_agreement(items_of_kind(items, "estimate"))
  out <- character()
  emitted <- character()
  for (it in in_steps) {
    header <- STEP_SECTIONS[[it$kind]]
    if (!(header %in% emitted)) {
      out <- c(out, paste0(header, "\n"))
      if (identical(it$kind, "estimate") && nzchar(agreement)) out <- c(out, agreement)
      emitted <- c(emitted, header)
    }
    out <- c(out, render_step_object(it))
  }
  paste(out, collapse = "\n")
}

dispatch_report <- function(id, params) {
  run_with_capture(id, function() {
    handle_id <- params$handle_id
    if (is.null(handle_id)) stop("report: `handle_id` is required", call. = FALSE)

    include_ids <- unlist(params$include_ids %||% list())
    all_ids <- list_object_ids()
    if (length(include_ids) > 0) all_ids <- intersect(all_ids, include_ids)

    # `handle_types` mirrors the TypeScript session's handle types; class
    # inspection is the fallback.
    handle_types <- params$handle_types %||% list()
    items <- list()
    for (sid in sort(all_ids)) {
      if (!has_object(sid)) next
      obj <- get_object(sid)
      items[[sid]] <- list(id = sid, obj = obj, kind = classify_object(obj, sid, handle_types))
    }

    body <- paste0(report_header(), render_summary(items), "\n", render_steps(items), "\n",
                   render_figures(items), "\n", render_appendix(items))

    reports_dir <- did_output_dir("did-mcp-reports")
    path <- file.path(reports_dir, paste0(handle_id, ".md"))
    writeLines(body, con = path, useBytes = TRUE)

    report_info <- list(path = path, n_handles = length(items), created_at = Sys.time())
    class(report_info) <- c("report", "list")
    store_object(handle_id, report_info)

    list(
      result = list(
        handle    = handle_id,
        path      = path,
        n_handles = length(items),
        preview   = substr(body, 1, 1000)
      ),
      objectsCreated = list(
        list(
          id        = handle_id,
          type      = "report",
          rClass    = "report",
          summary   = sprintf("report with %d handle(s): %s", length(items), path),
          sizeBytes = as.numeric(file.info(path)$size %||% 0),
          schema    = list(path = path, n_handles = length(items))
        )
      )
    )
  })
}
