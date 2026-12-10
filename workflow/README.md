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
     treated at the same date, leaving no valid comparison group.
   - Step 2 Diagnostics → Goodman-Bacon forbidden comparisons + TwoWayFEWeights negative
     weights → severity (STAGGERED only).
   - Step 3 Estimation → the robust estimators run in parallel; one reviewed synthesis compares
     their static overall ATTs and carries forward the primary event study with its covariance.
   - Step 4 Power → `pretrends` detectable-trend slopes.
   - Step 5 Sensitivity → HonestDiD relative-magnitudes bounds for the average post-period
     effect and the breakdown value M̄ (the largest M̄ whose robust interval excludes zero).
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
   without it, a non-significant effect is `INCONCLUSIVE`.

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
| `clusterVar` | `idVar` | Cluster at the treatment-**assignment** level (e.g. state, not county). |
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

## Outputs

Written to `analyses/<slug>/`:

- `packages-report.md` — installed versions, source revisions, and comparison with the recorded environment.
- `config.md` — the resolved column mapping and rationale.
- `01_structure.md` … `05_sensitivity.md` — per-step writeups.
- `tables/`, `figures/` — every generated CSV and plot.
- `artifact-audit.md` — the consolidated integrity check.
- `implementation.json` — machine-readable contract: config, every step result (incl. the
  `{betahat, tVec, sigma}` event-study triples), and verdicts.
- `report.md` (or `report-<audience>.md` per variant) — the final reviewed report.
- `review-log.md` — the review mode, what every reviewer raised and how many rounds each loop took.

## Agent topology and cost

| Phase | Full review | Lite review |
|---|---|---|
| Preflight, Packages, Configure | 1 each | 1 each |
| Each of the 5 steps, per round | 1 executor + 3 reviewers | 1 executor + 1 reviewer |
| Step 3 also | up to 5 estimators in parallel | same |
| Artifact Audit | 1 (+ bounded remediation) | same |
| Report, per audience | 1 writer + 2 reviewers per round | 1 writer + 1 reviewer per round |
| Compile | one write-agent per 4 output files (usually 3) | same |

For a staggered design with one audience and all five estimators, a run with no revisions uses
about 35 agents in full mode and 24 in lite mode. At the default round limits the worst cases
are about 81 and 36. Watch progress with `/workflows`.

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
