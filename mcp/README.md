# did-mcp

MCP server that exposes the `did-analysis` skill's 5-step workflow as agent-callable tools. Claude Code (or any MCP client) can run the workflow end-to-end instead of writing R code for the user to paste.

## Contents

- [Architecture](#architecture)
- [Status](#status)
- [Tool contract changes in 2.2.0](#tool-contract-changes-in-220)
- [Tool contract changes in 2.1.0](#tool-contract-changes-in-210)
- [Replay export](#replay-export)
- [Robustness grid](#robustness-grid)
- [Build](#build)
- [Configuration](#configuration)
- [R packages](#r-packages)
- [Register with Claude Code](#register-with-claude-code)
- [Register with Other MCP Clients](#register-with-other-mcp-clients)
- [Development](#development)
- [Troubleshooting](#troubleshooting)

## Architecture

- **TypeScript** server via `@modelcontextprotocol/sdk`, stdio transport
- **Persistent R subprocess** per session, NDJSON over stdin/stdout (`r/bridge.R`)
- **Object-handle session state** — tools return typed handles (`panel_1`, `estimate_1`, …) that later tools consume
- **Worker pool** with 1 active + 1 standby R process; recycle every 100 calls or 60 minutes; promote the standby on a crash or a timed-out call
- **Write-through persistence** — each serializable handle is saved to disk (`saveRDS`, atomic rename) when it is created, so handles survive a recycle, a crash or a killed worker; plots and reports go to a per-session output folder that outlives the workers

See `../AGENTS.md` for monorepo conventions; the skill's workflow contracts live in `../skill/references/did-step-{1..5}-*.md`.

## Status

**Phase 1 (shipped)** — scaffolding + smoke test.
- `did_ping` — round-trip through the R bridge
- `did_session` — list/inspect/drop handles, show pool status

**Phase 2 (shipped)** — Step 1 tools: `did_load_panel`, `did_check_panel`, `did_profile_design`, `did_plot_rollout`, `did_recode_never_treated`.

**Phase 3 (shipped)** — Step 3 estimators: `did_estimate` (cs / sa / bjs / did2s / staggered), `did_compare_estimators`, `did_extract_event_study` (with optional `min_e` / `max_e` event-window trimming for downstream power and sensitivity checks).

**Phase 4 (shipped)** — Step 4 power and Step 5 sensitivity: `did_power_analysis` (pretrends::slope_for_power + optional pretrends::pretrends), `did_honest_sensitivity` (HonestDiD relative-magnitudes + smoothness + original CI + breakdown M for a named target parameter).

**Phase 5 (shipped)** — Step 2 TWFE diagnostics: `did_diagnose_twfe` (bacondecomp::bacon + TwoWayFEWeights::twowayfeweights, unified severity bands, auto-synthesized post-indicator, bacon skipped on unbalanced / very large panels with a weights-only fallback).

**Phase 6 (shipped)** — polish: `did_plot` (event-study or HonestDiD sensitivity plot), `did_drdid` (standalone doubly-robust DiD for two-period slices), `did_report` (markdown narrative across every step in a session), Parquet loader in `did_load_panel`, minimal vitest coverage of the TS tool wiring.

**Phase 7 (shipped)** — `did_export_replay`: an agent-free replay folder (see [Replay export](#replay-export)).

**Phase 8 (shipped)** — `did_robustness`: a grid that reruns the main specification with one choice changed per row (see [Robustness grid](#robustness-grid)); replay exports gain `specifications.md`. With it the server has 18 tools.

## Tool contract changes in 2.2.0

These changes can alter results. Re-run analyses made with earlier versions instead of
comparing old and new numbers directly.

- **`did_honest_sensitivity` default target (behaviour change):** the default `target` is now
  `"overall_att"`, not `"post_average"`. It weights the post-period effects (e ≥ 0; anticipation
  periods get weight 0) by the treated units observed at each event time. In a balanced panel
  this is the estimators' overall ATT (the average over treated unit-periods); for
  Callaway–Sant'Anna it equals `did`'s simple aggregation exactly. To keep the old behaviour pass
  `target: "post_average"` (the equally weighted average of the effects at e ≥ 0). When an event
  study has no composition (for example one built without `did_estimate`), the default falls back
  to `post_average`; asking for `overall_att` explicitly then fails with a message.
- **`did_honest_sensitivity` new fields:** `target_estimate` and `target_se` (`sqrt(l'Σl)`,
  weights held fixed), and `notes`. Notes name event times in the target that rest on fewer than
  10 treated clusters, and warn when the estimator's own overall-ATT standard error exceeds 1.2
  times `target_se`: HonestDiD holds the weights fixed, so the breakdown may overstate
  robustness. On `did::mpdta` clustered by state, `did`'s SE for the simple ATT is 0.0155
  (analytic) or 0.0171 (bootstrap) against 0.0096 for the fixed-weight combination; at the county
  level they agree (0.0121 and 0.0117). When an event window leaves out post event times the
  estimate observes (`max_post_periods` here, or `max_e` given to `did_estimate` or
  `did_extract_event_study`), the overall-ATT target covers the window only: `target_label` says
  "overall ATT over the window only", a note names the event times left out and how to include
  them, and the standard-error comparison is skipped. Estimates record those event times in
  `metadata.observed_post_event_times`, and event-study handles carry them. When the default
  target falls back to `post_average` because the composition has no treated units at some post
  event time, a note says so.
- **`cluster_var`:** `did_profile_design` now returns `assignment_levels` (`var`, `n_groups`,
  `n_treated_groups`, finest first) and, when a column qualifies, `assignment_note`. Pass that
  column as `cluster_var` to `did_estimate` and `did_compare_estimators`; the default remains the
  unit id, which understates uncertainty when treatment was assigned at a higher level. A column
  qualifies when it is constant within each unit, has no missing values, has at least 2 groups
  and at most half as many groups as units, has more groups than distinct treatment timings
  (never treated counts as one), and has one timing per group.
- **Cluster metadata:** estimate metadata gains `clusters` (`var`, `unit_level`, `n_clusters`,
  `n_treated_clusters`, `n_never_treated_clusters`, `treated_clusters_by_cohort`, `applied`,
  `few_threshold` = 10) and `event_composition` (per event time: cohorts, `n_treated_units`,
  `n_treated_clusters`). Warnings cover fewer than 10 treated clusters overall or at some event
  times, and that `staggered` cannot cluster. `did_extract_event_study` handles carry `clusters`,
  `event_composition` and `source_overall` (`att`, `se` of the source estimate). Both describe the
  estimator's own sample: a unit counts at event time e when it has an outcome in period g + e.
  `cs` counts the rows `did` used (its own data: rows with missing values dropped, the periods it
  cannot use left out, then units not observed in every remaining period; cohorts it did not
  estimate count as untreated) and `staggered` the rows its balancing keeps (rows with a missing
  outcome dropped, then units not observed in every period, then single-unit cohorts); both say in
  `metadata.warnings` how many units were left out, and their estimates are those of the packages
  called directly. `sa` counts the rows `feols` used, so without never-treated units the
  last-treated cohort is a control, not treated.
- **Sun–Abraham comparison group:** reported as `nevertreated` when never-treated units exist
  (was `never_or_last_cohort`). Without them it stays `last_treated_cohort`. `staggered`'s
  normalized e = −1 row is flagged as the reference.
- **Callaway–Sant'Anna without never-treated units:** `did` then keeps the last-treated cohort
  as the comparison group and drops the periods from its treatment on, under either
  `control_group`. With `control_group: "nevertreated"`, `metadata.control_group` is now
  `last_treated_cohort` (was `nevertreated`), and under either choice
  `metadata.control_cutoff_period` gives the first period dropped and a reliability note names
  the cohort (it was described as a dropped single-unit cohort). The estimates do not change.
- **`did_power_analysis`:** optional `target` (as in `did_honest_sensitivity`); the result carries
  `target` (`target`, `target_label`, `l_vec`, `estimate`) and `notes`, which say when the target
  leaves out post event times an event window (`max_e`) cut or falls back to equal weights. Each
  detectable slope has `slope`
  (outcome units per period), `implied_bias` (slope × Σ l_e (e − reference)) and `bias_ratio`
  (`|implied_bias| / |target estimate|`). New `seed` (default 20260101) fixes the randomized
  integrals in `pretrends`; the value used is returned as `seed_used`.
- **`did_export_replay` (new):** writes an agent-free replay folder; see
  [Replay export](#replay-export). Call it at the end with a durable absolute `dir`; data are
  copied only with `include_data`. The folder includes `specifications.md`, a table of every
  specification the session estimated.
- **`did_robustness` (new):** reruns a base specification with one choice changed per row; see
  [Robustness grid](#robustness-grid). Read-only: it creates no handles.
- **`did_drdid`:** new `seed`. With `boot: true` the bootstrap runs under it (default 20260101)
  and `metadata.seed_used` reports it, so reruns and replays agree.
- **`did_ping`:** returns `setup` (`ready`, `missing_required`, `missing_optional`,
  `install_command`, `installer`). When `ready` is false, show the user `install_command`.
  `./install.sh --check` runs the same prerequisite check from the command line.

## Tool contract changes in 2.1.0

These changes can alter results. Re-run analyses made with earlier versions instead of
comparing old and new numbers directly.

- **All tools:** arguments are validated. An unknown or misspelled argument (for example
  `target_power` instead of `target_powers`) returns an error instead of being ignored.
- **`did_estimate` and `did_compare_estimators`:** new `base_period` for Callaway–Sant'Anna,
  `"universal"` (default) or `"varying"`. With `"universal"`, every event-time coefficient is
  measured against period −1, which is what Steps 4 and 5 assume. New `seed` makes bootstrap
  results reproducible; the seed used is returned as `metadata.seed_used`.
- **All estimators:** always-treated units (first treated at or before the first sample
  period) are dropped before estimation and counted in `metadata.n_always_treated_dropped`.
- **Sun–Abraham:** without never-treated units, the last-treated cohort is the control and
  periods from its treatment date on are dropped (`control_group: "last_treated_cohort"`,
  `control_cutoff_period`). Coefficients that fixest drops as collinear are reported as
  warnings, for did2s too.
- **did2s and staggered:** a warning says their pre-period coefficients are not comparable
  placebo estimates; use cs or sa for Steps 4 and 5.
- **`did_extract_event_study`:** Callaway–Sant'Anna event studies now carry their full
  covariance, computed from the influence function, instead of a diagonal approximation.
  Clustered above the unit, it follows the installed `did`: `did` 2.5.0 and later sum the
  influence function within clusters, with or without the bootstrap; older versions average
  it within clusters and cluster only with the bootstrap, so with the bootstrap off
  `vcov_source` is `"influence_function_unit_level"`. In the CS estimate metadata,
  `clustering_applied` is `false` only when a requested coarser cluster variable was not
  applied; unit-level runs report `true`. The result records `reference_period`,
  `estimator` and `base_period`.
- **`did_power_analysis` and `did_honest_sensitivity`:** `reference_period` defaults to the
  event study's own (−1, or −1 − anticipation). Pre-periods are those before it and
  post-periods those after it. Event studies with `base_period: "varying"` are refused, and
  gaps in the event times produce a warning. The `post_average` target averages the effects
  at e ≥ 0; anticipation periods get weight 0.
- **Time limits:** every tool call has a time limit (see [Configuration](#configuration)). A
  call that runs past it is stopped, its R worker is replaced, and the session's handles are
  restored.
- **`did_honest_sensitivity`:** new `target` names the parameter the bounds are for:
  `"post_average"` (the default in 2.1.0; the default is `"overall_att"` from 2.2.0) or `"first_post"`.
  `l_vec` gives custom weights over the post-treatment periods and overrides `target`.
  The response names the target it used.
- **`did_honest_sensitivity` breakdown:** `breakdown_M` is the largest tested M whose
  robust confidence interval excludes zero. `breakdown_censored` is true when every tested M
  excludes zero, so the true breakdown lies above the grid. `significant_original` is false
  when the original confidence interval already covers zero; `breakdown_M` is then 0.
- **`did_power_analysis`:** `alpha` is removed; `pretrends::slope_for_power` never used it.

## Replay export

`did_export_replay` writes the session's analysis as a folder that a coauthor or referee
reruns with only R and the R packages: no agent, no Node, no MCP server.

```text
did_export_replay { "dir": "/abs/path/to/replay", "include_data": false, "overwrite": false }
```

- `dir`: absolute path of a durable folder. Default: `replay/` in the session output folder
  (a temporary location; pass a durable `dir` to keep the export).
- `include_data` (default `false`): copy the input files into `data/`. Otherwise only their
  names, sizes and SHA-256 checksums are recorded.
- `overwrite` (default `false`): a non-empty `dir` is refused unless `overwrite` is `true`
  and the folder holds a did-mcp `replay.json` from an earlier export. An overwrite removes
  only what an export or a replay run writes: the top-level files, the step files in
  `expected/` and `results/`, and the R sources `replay.json` lists. `data/`, `outputs/` and
  any other file stay.

The server logs every successful R call a tool makes (sequence number, tool, RPC method, the
exact params, handles created, the result and the input files' checksums). Failed calls and
`ping`, `restore`, `list_objects` and `drop_object` are not logged. The result names the folder,
the number of steps and the files written.

| File | Content |
|---|---|
| `analysis.R` | One commented block per step; each passes the step's params, as a JSON literal, to the same `dispatch()` the server uses |
| `R/` | Copies of the R sources the bridge loads, plus `replay_runner.R` |
| `calls.json` | The steps: tool, RPC method, params, handles created |
| `specifications.md` | Every specification the session estimated (`did_estimate`, `did_compare_estimators`, `did_drdid`, `did_robustness` rows), with the overall ATT, SE, CI and units |
| `inputs.json` | Input file names, sizes and SHA-256 |
| `environment.json` | R version, platform, did-mcp version, package versions |
| `expected/` | The original result of each step |
| `results/` | Written by each rerun |
| `README.md`, `replay.json` | Instructions and the marker an overwrite requires |

Rerun with `Rscript analysis.R` from any folder (not `--vanilla`, so the user's library or
renv applies, or set `R_LIBS`). Inputs come from `data/` next to the script or from
`DID_REPLAY_DATA_DIR`. The script verifies the checksums first and stops on a mismatch
(`DID_REPLAY_IGNORE_CHECKSUMS=1` skips this), warns when an installed package version differs
from `environment.json`, and at the end compares every step's result with `expected/`:
numbers at a relative tolerance of 1e-8, text exactly once local paths in it are reduced to
their last part and date-times (when a step ran, as in the report's "Generated" line) are
masked. Fields that hold file paths, timings or package provenance are skipped. It
prints `REPLAY MATCH` or `REPLAY MISMATCH` (exit status 1).

Absolute local paths are never written: input files are renamed to their base names, and
paths in the recorded results are reduced to their last part. One rule does this for the
export and for the rerun (`scrubPaths` in `src/replay/spec.ts`, `replay_scrub_text` in
`r/replay_runner.R`; `src/replay/scrub-cases.json` tests both). Known local folders (home,
temp, output and input folders) are recognised whole, even with spaces in their names.

Seeds. Every random step runs under a seed that is part of its params. When a call carried
none, the seed R used (`seed_used`, default `20260101`) is written into `analysis.R` and
`calls.json` (`seed_made_explicit`). `did_power_analysis` now takes an optional `seed` too:
pretrends computes power with `mvtnorm::pmvnorm`, a randomized integral, so unseeded runs
differed in the fourth digit. It runs under the seed and returns `seed_used`.

## Robustness grid

`did_robustness` reruns a base specification, changing one choice per row, and returns the
rows with a summary. It creates no handles.

```text
did_robustness { "panel_id": "panel_1", "estimator": "cs", "outcome_var": "lemp",
                 "xformla_vars": ["lpop"], "cluster_var": "state",
                 "vary": ["estimator", "control_group", "covariates", "cluster", "drop_cohort"] }
```

The base specification takes `did_estimate`'s arguments (`estimator` default `cs`,
`outcome_var`, `xformla_vars`, `cluster_var`, `control_group`, `est_method`, `anticipation`,
`weights_var`, `bstrap`, `cband`, `base_period`, `min_e`, `max_e`, `seed`), and its row equals
`did_estimate` with them. If the base fails, the call fails. `vary` names the dimensions;
the default is every dimension except `drop_cohort`.

| Dimension | Rows |
|---|---|
| `estimator` | Each other estimator, with the same outcome, covariates, clustering and weights. `staggered` is skipped with covariates or weights, and cannot cluster: with a base clustered above the unit its row has a unit-level standard error (`clustering_applied: false`). |
| `control_group` | cs only: the other comparison group. Without never-treated units, `nevertreated` means the last-treated cohort, and the row's label says so. |
| `anticipation` | cs only: 1 when the base has 0, otherwise 0. |
| `covariates` | The base estimator without its covariates (skipped when there are none). |
| `est_method` | cs with covariates only: the other two of `dr`, `ipw`, `reg`. |
| `cluster` | The unit when the base clusters above it, otherwise the finest assignment level of `did_profile_design`. Skipped for `staggered`. |
| `drop_cohort` | The sample without each treated cohort in turn (2 to 20 treated cohorts). Units first treated after the last period are never treated within the panel and get no row. |

Each row has `row`, `dimension`, `change`, `estimator` and `status`. A row with `status: "ok"`
reports `att`, `se`, `ci_lower`, `ci_upper`, `ci_side` (`below`, `includes_zero` or `above`),
`pvalue`, `diff_from_base`, `same_target`, `cohorts`, `n_units`, `control_group`,
`cluster_var`, `clustering_applied`, `n_clusters`, `n_treated_clusters`, `dropped_cohort`,
`overall_source`, the cs settings (`anticipation`, `est_method`), `covariates`, and up to five
`warnings` and `reliability_notes` (`n_warnings` counts them all). A row that does not apply
has `status: "skipped"` and a reason in `message`; a row whose estimator failed has
`status: "error"` and the R message, and the other rows still run.

`same_target` says whether a row estimates the base's target: the same treated cohorts at each
post-treatment event time its event study estimated (`cohorts` lists them). A row without a
cohort does not, nor does an `anticipation` row when one of the two specifications leaves out
a cohort first treated too early to have an unanticipated base period (on `mpdta`, cohort 2004
under `anticipation = 1`); its note says which one. Compare such a row with an estimate for the
same cohorts, not with the base.

`summary` gives `base_att`, `base_se`, `base_ci_side`, the counts of rows by status and
`n_ci_excludes_zero`, then two blocks: `same_target` for the rows that keep the base's target
(the base included) and `other_target` for the rest. Each block has `n`, `rows`, `att_min`,
`att_max`, `n_opposite_sign` and `rows_changing_significance` (rows whose 95% CI lies
differently from the base's: below zero, including zero, or above it; rows without an
interval are not listed); `same_target` adds `max_abs_diff_from_base`. Without a base estimate
there is no distance, and without a base sign (an estimate of exactly 0) no `n_opposite_sign`.
`n_target_unknown` counts rows whose cohorts are not reported (for example `staggered` without
never-treated units, which has no event study); a note names them. `notes` say how to read the grid: the first warns
that picking a row after seeing the results is specification searching, and others say that
rows share the data and are not separate tests, that estimator rows' standard errors come
from each package's own variance estimator, and what a row with another target estimates.

The base period is not a dimension: for post-treatment periods cs compares each period with
the last period before g − anticipation under either `base_period`, so the overall ATT does
not change. Every row runs under the same seed (default 20260101), so each row is
reproducible and a replay reruns it exactly. Rows that keep the base's units and clusters also
reuse its bootstrap weights; rows that change the sample or the cluster variable draw
different ones. Rows are scratch estimates: they stay in memory and are never written to the
session folder. `npm run test:contracts` checks every row against a direct estimate.
The time limit is 30 minutes (`DID_MCP_TIMEOUT_DID_ROBUSTNESS_MS`).

## Build

Requires Node.js 22 or newer and R 4.x.

```bash
cd mcp
npm ci           # installs the locked dependencies
npm run build    # writes dist/index.js
```

`npm run bundle` writes `bundle/did-mcp.mjs`, a single-file server that needs no
`node_modules`. The Claude Code plugin in this repo runs that file, so rerun
`npm run bundle` after any change under `src/`.

## Configuration

The server reads these environment variables at startup and rejects invalid values with a
clear error.

| Variable | Default | Effect |
|---|---|---|
| `R_PATH` | `Rscript` | Rscript the R workers run. |
| `DID_MCP_TIMEOUT_MS` | per tool | Time limit for every tool call, in ms. |
| `DID_MCP_TIMEOUT_<TOOL>_MS` | per tool | Time limit for one tool, e.g. `DID_MCP_TIMEOUT_DID_ESTIMATE_MS`; wins over `DID_MCP_TIMEOUT_MS`. |
| `DID_MCP_RECYCLE_AFTER_CALLS` | `100` | Planned worker recycle after this many calls (`0` recycles after every call; for tests). |
| `DID_MCP_BRIDGE_SCRIPT` | found next to the server | Path to `r/bridge.R`, for unusual layouts. |

Built-in time limits: 2 minutes per call, 10 minutes for `did_estimate`, 15 minutes for
`did_compare_estimators` and `did_honest_sensitivity`, 30 minutes for `did_robustness`, and
10 minutes to restore handles into a replacement worker.

Plots and reports are written to `$TMPDIR/did-mcp/outputs/<session>/`; `did_session` with
`action: "status"` shows the folder as `pool.outputDir`. The pool sets
`DID_MCP_OUTPUT_DIR` and `DID_MCP_SESSION_DIR` for its R workers; do not set them yourself.

## R packages

Install missing packages from the shared [registry](../skill/references/package-registry.json):

```bash
Rscript r/install_packages.R --dry-run
Rscript r/install_packages.R
# Core runtime only:
Rscript r/install_packages.R --required-only
```

Existing versions are retained. Required packages must succeed; optional packages are
best-effort, and manual packages are listed for use when needed. `pretrends` and
`synthdid` install from GitHub. Method priority and installation policy are separate.

`did_ping` returns `bridge.package_provenance` from the actual R worker, including R/library
paths, installed versions, and recorded GitHub SHAs. Estimator responses include the
package used in `metadata.packages`. `version` follows an already-loaded namespace;
`installedVersion` and `loadedVersion` expose differences after an in-session update.
Restart the worker before validating such an environment. Workers use `Rscript --vanilla`; project startup
configuration may differ from a separate R session. See
[package maintenance](../skill/PACKAGE_MAINTENANCE.md) for installed help and API checks.

## Register with Claude Code

Claude Code reads MCP servers from `~/.claude.json` (local and user scope) and from
`.mcp.json` in a project root. It does **not** read `mcpServers` from
`~/.claude/settings.json`; an entry there is ignored.

**User scope (all your projects).** From this `mcp/` directory, after `npm run build`:

```bash
claude mcp add did-mcp --scope user -e R_PATH="$(command -v Rscript)" -- node "$PWD/dist/index.js"
```

`../install.sh --yes` builds the server and runs this command for you. To move the server
to a new checkout, run `claude mcp remove did-mcp --scope user` and add it again.

**Project scope (shared through git).** Save [`mcp-config.example.json`](mcp-config.example.json)
as `.mcp.json` in the project root and replace both paths. Claude Code asks each user to
approve project servers on first use.

**Plugin.** The repository's Claude Code plugin starts the bundled server
(`bundle/did-mcp.mjs`) for you; set the Rscript path with `/plugin configure`. See the
[root README](../README.md#install).

Verify the wiring:

```bash
claude mcp get did-mcp    # shows the command, R_PATH, and "Connected"
```

Then, in Claude Code: "Call did_ping and show me the result." You should get back a JSON
blob with `pong: true`, the R version, the jsonlite version, and the bridge PID.

Register the server once. With both the plugin and a `claude mcp add` entry, every
`did_*` tool appears twice.

## Register with Other MCP Clients

`did-mcp` uses the standard MCP stdio transport. For other agents, configure the
client to launch the single-file bundle, which needs Node 22 or newer and no
`npm install`:

```bash
node /absolute/path/to/DID/mcp/bundle/did-mcp.mjs
```

[`../docs/other-clients.md`](../docs/other-clients.md) has the configuration for OpenAI Codex,
Cursor (now Grok Build), Antigravity CLI, Gemini CLI, VS Code with GitHub Copilot and Claude
Desktop.

Set `R_PATH` to the absolute path of `Rscript` when it is not already on the
client's `PATH`. Most clients accept the `mcpServers` block in
[`mcp-config.example.json`](mcp-config.example.json). The skill itself is
markdown-only; agents without a Claude Code-style skill mechanism can still load
`../skill/SKILL.md` and the referenced guides as normal context, then prefer the
`did_*` tools when the MCP server is registered.

## Development

- One tool per file under `src/tools/`. Each file calls `defineTool` with a strict zod input
  schema (unknown arguments are rejected), annotations, an optional time limit and a handler;
  `src/tools/index.ts` registers them. Shared schema fragments live in `src/tools/schemas.ts`.
- R-side handlers are `dispatch_<method>` functions in `r/` (`bridge.R` and the `step*_dispatch.R`
  / `step*.R` modules it sources). They should mirror the R code documented in
  `../skill/references/did-step-*-*.md` so the MCP path and the skill's code-generation
  fallback produce identical results.
- Build: `npm run dev` (watch mode), `npm run build` (once), `npm run bundle` (plugin file).
- Tests: `npm test` (vitest; set `DID_MCP_SKIP_R_TESTS=1` to skip the tests that start R) and
  `npm run test:contracts` (R estimator and inference contracts). The replay integration test
  (`src/replay/replay.integration.test.ts`) also needs did, HonestDiD and pretrends. Without
  them it skips and names the missing packages. `DID_MCP_REQUIRE_R_PACKAGES=1` makes it fail
  instead, as in CI's R job. Fixtures: `did::mpdta` and
  `create_did_example_data()` from `../skill/references/did-step-1-treatment-structure.md` —
  no external CSVs.
- Smoke tests: `npm run smoke:all` covers the standard server path, all five estimators, and edge cases; `npm run smoke:recycle` forces an R worker recycle before nearly every tool call to verify handle persistence.
- Real-example validation: `npm run validate:real` runs the six DID Examples
  datasets. Point `DID_EXAMPLES_DIR` at their folder; see
  [`REAL_DATA_VALIDATION.md`](REAL_DATA_VALIDATION.md). The generated report records each
  scenario's validation-panel preparation notes so reviewers can distinguish
  source datasets from the MCP-sized panels loaded during the run.
- DID Examples CSV preparation is shared with the skill fallback audit through
  `../scripts/did-examples-lib.mjs`; update that helper rather than copying
  prep logic into multiple validation scripts.

## Troubleshooting

**`Rscript: command not found`** — set `R_PATH` to the absolute path of your Rscript binary (`which Rscript`): re-add the server with `-e R_PATH=...`, or for the plugin run `/plugin configure did-analysis@did-analysis`.

**`did-mcp` is missing from `/mcp`** — it was probably added to `~/.claude/settings.json`, which Claude Code does not read for MCP servers. Remove that entry and register the server with `claude mcp add` as above.

**`jsonlite is not installed`** — run `Rscript r/install_packages.R`; the bridge requires jsonlite to communicate.

**Server fails to start in time** — the server waits for its R workers before it connects. On a slow machine, start Claude Code with a longer startup timeout, e.g. `MCP_TIMEOUT=60000 claude`.

**Server starts but `did_ping` hangs** — R process may be stalled on an interactive prompt. Check stderr in Claude Code's logs. The worker watches for `y/n` prompts and reports stalls.

**Worker pool keeps crashing** — something is killing the R process before it reaches the NDJSON loop. Test the bridge directly:
```bash
echo '{"id":1,"method":"ping","params":{"echo":"hi"}}' | Rscript r/bridge.R
```
Expected output: **two** NDJSON lines.
1. The ready sentinel: `{"id":0,"result":{"ready":true,"pid":...}}` — emitted once after the bridge finishes sourcing its companion files.
2. The ping response: one JSON object with `"pong":true`, `r_version`, `jsonlite_version`, `echo`, and `bridge_pid`.

If you only see line 1, the bridge started fine but your request was malformed. If you see no lines, R failed before reaching the main loop — check stderr.
