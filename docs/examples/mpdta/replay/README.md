# Replay of a did-mcp analysis

Rerun the analysis with only R and the R packages it used: no agent, no Node, no MCP
server. Created by `did_export_replay` (did-mcp 2.2.0).

## Rerun

```bash
cd <this folder>
Rscript analysis.R
```

Do not use `--vanilla`, so your user library or renv project applies; or set `R_LIBS`.
The script sources the bundled R code, checks the input checksums, warns when an installed
package version differs from `environment.json`, runs the 13 steps below, writes
each result to `results/`, and compares it with `expected/`: numbers at a relative
tolerance of 1e-8, text exactly once local paths in it are reduced to their last part and
date-times (when a step ran) are masked. Fields holding file paths, timings or package
provenance are skipped. It prints
`REPLAY MATCH` or `REPLAY MISMATCH` and exits with status 1 on a mismatch.

Environment variables: `DID_REPLAY_DATA_DIR` (input folder, default `data/`) and
`DID_REPLAY_IGNORE_CHECKSUMS=1` (skip the input checks).

## Data

Copies are in `data/`.

- `mpdta.csv` (132325 bytes, SHA-256 `74f3a353e323d4d7fe5e95a4e8429517da16adad1edee9ed693138ac4ee64970`)

## Steps

1. `did_load_panel` (load_panel)
2. `did_check_panel` (check_panel)
3. `did_profile_design` (profile_design)
4. `did_plot_rollout` (plot_rollout)
5. `did_diagnose_twfe` (diagnose_twfe)
6. `did_compare_estimators` (compare_estimators)
7. `did_robustness` (robustness)
8. `did_extract_event_study` (extract_event_study)
9. `did_power_analysis` (power_analysis)
10. `did_honest_sensitivity` (honest_sensitivity)
11. `did_plot` (plot)
12. `did_plot` (plot)
13. `did_report` (report)

## Files

| File | Content |
|---|---|
| `analysis.R` | One block per step; each calls the did-mcp R handler with the recorded parameters |
| `R/` | The did-mcp R sources (`bridge.R`, handlers, `replay_runner.R`) |
| `calls.json` | The recorded steps: tool, method, parameters, handles created |
| `specifications.md` | Every specification the session estimated, with its overall ATT |
| `inputs.json` | Input file names, sizes and SHA-256 checksums |
| `environment.json` | R version, platform, did-mcp version and package versions |
| `expected/` | The original result of each step, for the comparison |
| `results/` | The result of each step in the latest rerun (written by `analysis.R`) |
| `outputs/` | Plots and reports the rerun writes |
| `replay.json` | Marker used by `did_export_replay` to recognise this folder |
| `data/` | Copies of the input files |

Bootstrap seeds are part of the recorded parameters, so random steps give the same numbers.
Absolute local paths are not stored anywhere in this folder.
