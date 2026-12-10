# did-mcp

MCP server that exposes the `did-analysis` skill's 5-step workflow as agent-callable tools. Claude Code (or any MCP client) can run the workflow end-to-end instead of writing R code for the user to paste.

## Contents

- [Architecture](#architecture)
- [Status](#status)
- [Tool contract changes in 2.1.0](#tool-contract-changes-in-210)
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
  `"post_average"` (default, the average of the post-treatment effects) or `"first_post"`.
  `l_vec` gives custom weights over the post-treatment periods and overrides `target`.
  The response names the target it used.
- **`did_honest_sensitivity` breakdown:** `breakdown_M` is the largest tested M whose
  robust confidence interval excludes zero. `breakdown_censored` is true when every tested M
  excludes zero, so the true breakdown lies above the grid. `significant_original` is false
  when the original confidence interval already covers zero; `breakdown_M` is then 0.
- **`did_power_analysis`:** `alpha` is removed; `pretrends::slope_for_power` never used it.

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
`did_compare_estimators` and `did_honest_sensitivity`, and 10 minutes to restore handles
into a replacement worker.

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
client to launch:

```bash
node /absolute/path/to/DID/mcp/dist/index.js
```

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
  `npm run test:contracts` (R estimator and inference contracts). Fixtures: `did::mpdta` and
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
