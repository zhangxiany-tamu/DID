# Replay of a did-mcp analysis. Run from this folder with:
#   Rscript analysis.R
# (not --vanilla, so your library or renv applies; or set R_LIBS). It needs only
# R and the R packages the analysis used: no agent, no Node, no MCP server.
#
# Input files are read from data/ next to this script, or from the folder in
# DID_REPLAY_DATA_DIR. Their SHA-256 checksums are verified before anything
# runs (set DID_REPLAY_IGNORE_CHECKSUMS=1 to skip). Every step's result is
# written to results/ and compared with expected/ at the end.

replay_root <- local({
  file_arg <- sub("^--file=", "", grep("^--file=", commandArgs(trailingOnly = FALSE), value = TRUE))
  if (length(file_arg) > 0L) {
    dirname(normalizePath(gsub("~+~", " ", file_arg[1], fixed = TRUE), mustWork = TRUE))
  } else {
    getwd()
  }
})
Sys.setenv(
  DID_MCP_BRIDGE_DIR = file.path(replay_root, "R"),
  DID_MCP_OUTPUT_DIR = file.path(replay_root, "outputs")
)
source(file.path(replay_root, "R", "bridge.R"))
source(file.path(replay_root, "R", "replay_runner.R"))
replay <- replay_open(replay_root)

# ---- Step 1 of 13: did_load_panel (RPC "load_panel") -> panel_1
replay_step(replay, 1L, "did_load_panel", "load_panel",
  params_json = r"---({
  "path": "mpdta.csv",
  "id_var": "countyreal",
  "time_var": "year",
  "treat_timing_var": "first.treat",
  "treat_var": "",
  "outcome_var": "lemp",
  "handle_id": "panel_1"
})---",
  input_params = c("path"))

# ---- Step 2 of 13: did_check_panel (RPC "check_panel")
replay_step(replay, 2L, "did_check_panel", "check_panel",
  params_json = r"---({
  "panel_id": "panel_1",
  "id_var": "countyreal",
  "time_var": "year",
  "treat_timing_var": "first.treat"
})---")

# ---- Step 3 of 13: did_profile_design (RPC "profile_design") -> design_profile_1
replay_step(replay, 3L, "did_profile_design", "profile_design",
  params_json = r"---({
  "panel_id": "panel_1",
  "id_var": "countyreal",
  "time_var": "year",
  "treat_timing_var": "first.treat",
  "treat_var": "",
  "handle_id": "design_profile_1"
})---")

# ---- Step 4 of 13: did_plot_rollout (RPC "plot_rollout") -> plot_1
replay_step(replay, 4L, "did_plot_rollout", "plot_rollout",
  params_json = r"---({
  "panel_id": "panel_1",
  "plot_type": "rollout",
  "id_var": "countyreal",
  "time_var": "year",
  "treat_timing_var": "first.treat",
  "outcome_var": "lemp",
  "handle_id_rollout": "plot_1"
})---")

# ---- Step 5 of 13: did_diagnose_twfe (RPC "diagnose_twfe") -> twfe_diagnostic_1
replay_step(replay, 5L, "did_diagnose_twfe", "diagnose_twfe",
  params_json = r"---({
  "panel_id": "panel_1",
  "handle_id": "twfe_diagnostic_1",
  "id_var": "countyreal",
  "time_var": "year",
  "treat_timing_var": "first.treat",
  "outcome_var": "lemp"
})---")

# ---- Step 6 of 13: did_compare_estimators (RPC "compare_estimators") -> estimate_1, estimate_2, estimate_3, estimate_4, estimate_5
replay_step(replay, 6L, "did_compare_estimators", "compare_estimators",
  params_json = r"---({
  "panel_id": "panel_1",
  "estimators": [
    "cs",
    "sa",
    "bjs",
    "did2s",
    "staggered"
  ],
  "handle_ids": [
    "estimate_1",
    "estimate_2",
    "estimate_3",
    "estimate_4",
    "estimate_5"
  ],
  "id_var": "countyreal",
  "time_var": "year",
  "treat_timing_var": "first.treat",
  "treat_var": "",
  "outcome_var": "lemp",
  "xformla_vars": [],
  "cluster_var": "state",
  "base_period": "universal",
  "seed": 20231
})---")

# ---- Step 7 of 13: did_robustness (RPC "robustness")
replay_step(replay, 7L, "did_robustness", "robustness",
  params_json = r"---({
  "panel_id": "panel_1",
  "estimator": "cs",
  "id_var": "countyreal",
  "time_var": "year",
  "treat_timing_var": "first.treat",
  "treat_var": "",
  "outcome_var": "lemp",
  "xformla_vars": [],
  "vary": [
    "estimator",
    "control_group",
    "anticipation",
    "covariates",
    "est_method",
    "cluster",
    "drop_cohort"
  ],
  "cluster_var": "state",
  "base_period": "universal",
  "seed": 20231
})---")

# ---- Step 8 of 13: did_extract_event_study (RPC "extract_event_study") -> event_study_1
replay_step(replay, 8L, "did_extract_event_study", "extract_event_study",
  params_json = r"---({
  "estimate_id": "estimate_1",
  "handle_id": "event_study_1"
})---")

# ---- Step 9 of 13: did_power_analysis (RPC "power_analysis") -> power_result_1
# The original call carried no seed; R used 20260101. It is written out below so the replay is exact.
replay_step(replay, 9L, "did_power_analysis", "power_analysis",
  params_json = r"---({
  "event_study_id": "event_study_1",
  "handle_id": "power_result_1",
  "target_powers": [
    0.5,
    0.8
  ],
  "seed": 20260101
})---")

# ---- Step 10 of 13: did_honest_sensitivity (RPC "honest_sensitivity") -> honest_result_1
replay_step(replay, 10L, "did_honest_sensitivity", "honest_sensitivity",
  params_json = r"---({
  "event_study_id": "event_study_1",
  "handle_id": "honest_result_1",
  "method": "relative_magnitudes",
  "refine_breakdown": true
})---")

# ---- Step 11 of 13: did_plot (RPC "plot") -> plot_2
replay_step(replay, 11L, "did_plot", "plot",
  params_json = r"---({
  "source_id": "event_study_1",
  "handle_id": "plot_2",
  "title": "Callaway\u2013Sant'Anna event study, mpdta"
})---")

# ---- Step 12 of 13: did_plot (RPC "plot") -> plot_3
replay_step(replay, 12L, "did_plot", "plot",
  params_json = r"---({
  "source_id": "honest_result_1",
  "handle_id": "plot_3",
  "title": "HonestDiD relative magnitudes: overall ATT"
})---")

# ---- Step 13 of 13: did_report (RPC "report") -> report_1
replay_step(replay, 13L, "did_report", "report",
  params_json = r"---({
  "handle_id": "report_1",
  "handle_types": {
    "panel_1": "panel",
    "design_profile_1": "design_profile",
    "plot_1": "plot",
    "twfe_diagnostic_1": "twfe_diagnostic",
    "estimate_1": "estimate",
    "estimate_2": "estimate",
    "estimate_3": "estimate",
    "estimate_4": "estimate",
    "estimate_5": "estimate",
    "event_study_1": "event_study",
    "power_result_1": "power_result",
    "honest_result_1": "honest_result",
    "plot_2": "plot",
    "plot_3": "plot"
  }
})---")

replay_finish(replay)
