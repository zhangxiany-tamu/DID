# did-pipeline workflow

`did-pipeline.js` is a [dynamic workflow](https://code.claude.com/docs/en/workflows) for
Claude Code: an orchestration script that fans a complete Difference-in-Differences analysis
out across many subagents in one session, with **every step independently reviewed before its
results are used downstream**. It is the orchestration counterpart to this repo's
[`skill/`](../skill) (the 5-step DiD method guides + R recipes) and [`mcp/`](../mcp) (the
`did_*` tool server). It is named `did-pipeline` so that it does not clash with the
`did-analysis` skill.

Give it a panel dataset and a column mapping; it runs the
[Roth–Sant'Anna–Bilinski–Poe](../skill/references/did-master-guide.md) 5-step procedure
end-to-end and writes an audience-tailored report you can read, plus a machine-readable
`implementation.json` and every intermediate CSV/figure/table.

> The output is a **reviewed draft analysis**, not a substitute for judgment. The estimates,
> diagnostics, and the report's claims should be checked by a human before use. The workflow is
> built to reduce — not eliminate — the usual failure modes (wrong never-treated coding, TWFE
> bias ignored, implausible magnitudes, malformed outputs the report then cites).

## Contents

- [What it does](#what-it-does)
- [Execution path](#execution-path)
- [Install](#install)
- [Invoke](#invoke)
- [Outputs](#outputs)
- [Data flow](#data-flow)
- [Plugin and permissions notes](#plugin-and-permissions-notes)
- [Agent topology and cost](#agent-topology-and-cost)
- [Customization](#customization)

## What it does

1. **Package environment (offline, report-only).** One agent checks the actual MCP worker or
   fallback R environment against the observed API baseline and last-validated versions.
   It reports installed versions and source revisions, flags missing required packages,
   and treats missing optional packages as informational. Upstream releases are not checked;
   no files or packages are changed. Exact installed help is available when an argument is needed.
2. **The 5-step procedure, each step reviewed.** A step's executor runs the method, then
   three independent reviewers run in parallel — **statistical** (correctness, assumptions,
   inference), **economic** (sign/magnitude plausibility, mechanism, applied sense), and
   **artifact-QA** (the CSVs/figures/tables exist, parse/render, and match the returned numbers).
   With `reviewMode: "lite"`, one combined reviewer covers all three. The step finishes only
   when no reviewer has an open blocking/major issue (capped by `maxStepReviewRounds` and a
   token-budget floor).
   - Step 1 Structure → routes the design (CANONICAL / STAGGERED / ADVANCED). It stops early
     with NO_TREATMENT when no unit is ever treated and with NO_COMPARISON when every unit is
     treated at the same date, leaving no valid comparison group. It also fixes the **cluster
     variable** for every later step: your `clusterVar` if given, else the first
     `assignment_levels` entry of `did_profile_design` (a column constant within unit, coarser
     than the unit, that nests treatment timing, e.g. state), else the unit id. The choice and
     its reason (`user_given`, `assignment_level`, `unit_fallback`) are recorded in the step
     result and `implementation.json`, passed to the estimators as `cluster_var`, and stated in
     the report. On the R fallback the agent applies the same rule (constant within unit,
     2 ≤ groups ≤ units/2, more groups than distinct treatment timings, one timing per group,
     no NAs).
   - Step 2 Diagnostics → Goodman-Bacon forbidden comparisons + TwoWayFEWeights negative
     weights → severity (STAGGERED only). These describe which comparisons a two-way
     fixed-effects regression makes; they do not measure its bias or test the design.
   - Step 3 Estimation → the robust estimators run in parallel; one reviewed synthesis compares
     their static overall ATTs (the average effect over treated unit-periods) and carries
     forward the primary event study with its covariance. Each estimator reports its estimand,
     comparison group, cluster variable with `n_clusters` / `n_treated_clusters`, the
     event-time composition for thin event times, and its reliability notes. Estimators that
     agree share the data and the parallel-trends assumption: agreement shows the answer does
     not hinge on the comparison group or imputation choice, not that the assumption holds.
     The synthesis then runs a robustness grid on the primary estimator's main specification
     (`did_robustness` with the arguments the estimator agent returned as `callArguments`,
     or the step 3 guide's recipe on the R path): one row per changed choice, including each
     treated cohort left out, and row 1 must reproduce the primary estimate. Every row goes to
     `tables/robustness_grid.csv` and into the report; the main estimate stays the primary
     estimator's, and rows that change the target are compared with an estimate for the same
     cohorts.
   - Step 4 Power → `pretrends` detectable-trend slopes in outcome units per period, with the
     `implied_bias` and `bias_ratio` that `did_power_analysis` returns for the same target as
     Step 5 (the overall ATT). `biasRatio` is the 50%-power slope's ratio, matching "powered
     (bias ratio < 1)" in the verdict; `powerQuality` is a secondary label. The R fallback uses
     the same definitions with weights proportional to the treated units at each post event time.
   - Step 5 Sensitivity → HonestDiD relative-magnitudes bounds for the overall ATT (post-period
     effects weighted by the treated units observed at each event time; the default target) and
     the breakdown value M̄ (the largest M̄ whose robust interval excludes zero). The step
     reports the target label, estimate and SE and every note the tool returns: event times
     resting on fewer than 10 treated clusters, and, when HonestDiD's fixed-weight SE is much
     smaller than the estimator's own, that the breakdown may overstate robustness.
3. **Consolidated artifact audit.** Before the report, a gate confirms every output file the report
   will cite is well-formed and mutually consistent (e.g. the event-study CSV matches the figure and
   the comparison table; the primary ATT is identical everywhere).
4. **Audience-tailored report + review.** A writer drafts the report for the chosen `audience`; a
   **correctness** reviewer (claims match the numbers) and an **audience-fit** reviewer (reads well
   for that audience) loop with the writer until both approve (one combined reviewer in lite
   mode). The report ends in one of the skill's seven evidence verdicts (`STRONG EVIDENCE |
   MIXED | FRAGILE | SUGGESTIVE | EVIDENCE OF NULL | UNINFORMATIVE | INCONCLUSIVE`), assigned
   as `final_evidence_assessment` in the Step 5 guide does. A non-significant effect counts as
   evidence of a null only when you pass `nullMargin` and the 95% CI lies within ±`nullMargin`;
   without it, a non-significant effect is `INCONCLUSIVE`. The report schema requires
   `conditionalStatements`: the verdict stated as conditions (the estimate and its precision, the
   null margin when relevant, the sensitivity result as "if post-treatment changes in the
   violation stay below M̄ = … times the largest pre-treatment change, the 95% interval for the
   overall ATT excludes zero", and the open assumptions: parallel trends, no anticipation, the
   clustering level). They are printed under the verdict line in `report.md`. A passed pre-test
   does not validate identification, and the report says so.
5. **Replay (MCP path only).** After the report, one agent calls `did_export_replay` with
   `dir = <runDir>/replay`: a folder with `analysis.R`, the R sources, `calls.json`,
   `inputs.json`, `environment.json`, `expected/` and a README. A coauthor reruns it with
   `Rscript analysis.R` (R only; it prints `REPLAY MATCH`). The data are not copied unless
   you pass `replayIncludeData: true`. The folder and step count are recorded in
   `implementation.json` and the run summary; an export without both counts as failed. The
   agent also reads the primary estimate's ATT and standard error from the exported
   `expected/` files at full precision, and the workflow compares them with the Step 3 numbers
   the report uses (relative tolerance 5e-3, which allows for an agent rounding a number to
   three significant digits). The result is `replay.primary.matchesReport`; a difference is
   logged, since the replay would then not reproduce the reported analysis. It is skipped on
   the R-fallback path, where the R recipes the agents ran already are the replay.

## Execution path

The workflow script never runs R or touches the filesystem — its subagents do. When the `did_*`
MCP tools are registered, agents prefer them; otherwise they run the R recipes documented in
[`skill/references/did-step-*.md`](../skill/references) via `Rscript`. The Preflight phase
detects which path is available and records it so all agents stay consistent. Either way,
cross-step state lives in the run directory's files and the structured results — not in any
in-memory R/MCP handle, which does not survive between isolated subagents.

The agents read the skill's guides by their repo paths (`skill/references/...`). Outside a
checkout of this repo they look for the installed skill instead (`~/.claude/skills/did-analysis`
or the plugin's `skill/` folder).

## Install

The repo's [`install.sh`](../install.sh) links the workflow for you. To do it by hand:

```bash
mkdir -p ~/.claude/workflows
ln -sfn "$(pwd)/workflow/did-pipeline.js" ~/.claude/workflows/did-pipeline.js
```

After linking, it is invocable as `/did-pipeline` (it appears in `/` autocomplete). The
Claude Code plugin in this repo also ships it; there it runs as `/did-analysis:did-pipeline`.

**Requirements:** R 4.x with the required packages (`Rscript mcp/r/install_packages.R`). The
MCP server is optional — without it, agents use the R fallback.

## Invoke

From inside Claude Code:

```
Run the did-pipeline workflow with args: {
  "data": "/abs/path/expansion.csv",
  "idVar": "state", "timeVar": "year", "outcomeVar": "emp",
  "gvar": "first_treat",
  "neverTreatedSourceCoding": "0",
  "audience": "economists"
}
```

or just `/did-pipeline` and describe the dataset — the Configure agent will resolve the path and
infer the column mapping (and flag it back so a wrong guess is catchable).

### Args

| Arg | Default | Notes |
|---|---|---|
| `data` | — | Path to a CSV/Parquet panel. If omitted, the Configure agent searches the tree. |
| `idVar`, `timeVar`, `outcomeVar` | — | Unit id, time, outcome columns. |
| `gvar` | — | Treatment-**timing** (cohort) column — the period a unit is first treated, **not** a 0/1 indicator. |
| `covariates` | `[]` | Optional time-invariant covariates. Used by cs directly and by sa, did2s and bjs interacted with time; staggered cannot use them. |
| `clusterVar` | detected | Cluster at the treatment-**assignment** level (e.g. state, not county). Default: the first `assignment_levels` entry of the design profile (Step 1), falling back to `idVar` only if none is found. An explicit value always wins; a blank one counts as not given. |
| `weightsVar` | — | Optional sampling-weights column; passed to estimators that accept weights. Omit to run unweighted. |
| `nullMargin` | — | Smallest effect that would matter, in outcome units, chosen before the analysis. A non-significant ATT whose 95% CI lies within ±`nullMargin` (and whose pre-test passes) is `EVIDENCE OF NULL`; one whose CI reaches beyond it is `UNINFORMATIVE`. |
| `neverTreatedSourceCoding` | `unknown` | How the raw data marks never-treated: `0` \| `NA` \| `Inf` \| `sentinel`. Recoded per estimator automatically. |
| `estimators` | `["cs","sa","did2s","bjs","staggered"]` | Robust estimators to run in parallel. None requires a balanced panel. |
| `audience` | `"economists"` | `economists` \| `statisticians` \| `general` \| `applied`. Pass an **array** to emit one report variant per audience. |
| `outputDir` | `"analyses"` | Base dir; a per-run `<slug>/` subfolder is minted under it. |
| `path` | `"auto"` | Force the execution path: `auto` \| `mcp` \| `rfallback`. |
| `skipPackageCheck` | `false` | Skip the local package environment report. |
| `reviewMode` | `"full"` | `full` (three step reviewers, two report reviewers) \| `lite` (one combined reviewer each). |
| `maxStepReviewRounds` | `2` (`1` in lite mode) | Cap on per-step executor⇄reviewer revision rounds. |
| `maxReportReviewRounds` | `2` (`1` in lite mode) | Cap on report revision rounds. |
| `replayIncludeData` | `false` | MCP path: copy the input data into the replay folder. Default: record only file names, sizes and checksums. |

## Outputs

Written to `analyses/<slug>/`:

- `packages-report.md` — installed versions, source revisions, and comparison with the recorded environment.
- `config.md` — the resolved column mapping and rationale.
- `01_structure.md` … `05_sensitivity.md` — per-step writeups.
- `tables/`, `figures/` — every generated CSV and plot, including `tables/robustness_grid.csv`.
- `artifact-audit.md` — the consolidated integrity check.
- `implementation.json` — machine-readable contract: config, the resolved cluster variable and
  its reason (`cluster`), every step result (incl. the `{betahat, tVec, sigma}` event-study
  triples), verdicts with their `conditionalStatements`, and the `replay` record.
- `replay/` — MCP path only: the agent-free replay folder (`analysis.R` and friends; see above).
- `report.md` (or `report-<audience>.md` per variant) — the final reviewed report.
- `review-log.md` — the review mode, what every reviewer raised and how many rounds each loop took.

## Data flow

Everything a tool returns and every file an agent reads or prints enters the conversation and
is sent to the model provider (Anthropic). That includes column names, summaries, estimates,
tables, report text and any data rows an agent prints. R reads the raw data file locally, so
the rows stay on your machine only if no agent prints them.

To keep the data local: the prompts tell every agent not to print data rows and to print
summaries instead (the configure agent maps the columns from per-column summaries), but an
agent can still slip, so review the transcript if the data are sensitive. Keep
`replayIncludeData` at its default `false`, so the replay folder records file names, sizes and
checksums rather than a copy of the data. The estimates, tables and report are sent regardless.

## Plugin and permissions notes

- From the Claude Code plugin the workflow is `/did-analysis:did-pipeline`; linked by
  `install.sh` it is `/did-pipeline`.
- Dynamic workflows may need to be turned on in Claude Code's settings (`/config`).
- Headless `claude -p` and the Agent SDK need an allow rule for the `Workflow` tool, for
  example `Workflow` or `Workflow(did-pipeline)`, because there is no prompt to approve it.

## Agent topology and cost

| Phase | Full review | Lite review |
|---|---|---|
| Preflight, Packages, Configure | 1 each | 1 each |
| Each of the 5 steps, per round | 1 executor + 3 reviewers | 1 executor + 1 reviewer |
| Step 3 also | up to 5 estimators in parallel | same |
| Artifact Audit | 1 (+ bounded remediation) | same |
| Report, per audience | 1 writer + 2 reviewers per round | 1 writer + 1 reviewer per round |
| Replay (MCP path only) | 1 | 1 |
| Compile | one write-agent per 4 output files (usually 3) | same |

For a staggered design with one audience and all five estimators, a run with no revisions uses
about 35 agents in full mode and 24 in lite mode (one more on the MCP path, for the replay
export). At the default round limits the worst cases are about 81 and 36. Time and token cost
have not been measured. Watch progress with `/workflows`.

## Customization

`did-pipeline.js` is a single self-contained plain-JavaScript file:

- `AUDIENCE_PROFILE` — add or edit an audience's tone/structure guidance.
- [`package-registry.json`](../skill/references/package-registry.json) — the editable package inventory.
  Run `node scripts/package-maintenance.mjs sync` at the repo root to regenerate the embedded
  `PACKAGES` constant and package index. `check` fails if either generated copy is stale.
- `runReviewedStep` and the per-step `criteria` — what each reviewer scrutinizes; tighten or loosen
  the bar there.
- `reviewMode`, `maxStepReviewRounds` / `maxReportReviewRounds` and the `*_BUDGET_FLOOR`
  constants — reviewer count, loop depth and when to stop on a low token budget.
- `FILES_PER_WRITER` — how many output files each compile write-agent copies.
- `STEP_GUIDE` — the skill guides the executors and reviewers read.

Per-step dependencies are sequential `await`; independent work (estimators, the
reviewers, file writes) uses `parallel()`. `node --test workflow/did-pipeline.test.mjs` runs
the orchestration tests with mocked agents.
