# Changelog

Notable changes to the `did-analysis` skill, the `did-mcp` server, the `did-pipeline`
workflow and the Claude Code plugin, newest first. One version number covers all four.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Upgrade steps are in [`MIGRATION.md`](MIGRATION.md); changes to tool arguments and results
are in [`mcp/README.md`](mcp/README.md#tool-contract-changes-in-220). **Breaking** marks a
change that needs action from you, such as a renamed command, a removed argument, or a new
default that gives the same call different numbers. Many fixes change numbers as well, so
re-run an analysis after upgrading instead of comparing old and new output.

## Contents

- [2.2.0 - Unreleased](#220---unreleased)
- [2.1.1 - 2026-12-09](#211---2026-12-09)
- [2.1.0 - 2026-12-09](#210---2026-12-09)
- [2.0.0 - 2026-04-23](#200---2026-04-23)
- [skill-v1.1.0-flat - 2026-04-09](#skill-v110-flat---2026-04-09)

## 2.2.0 - Unreleased

Two breaking changes, both under Changed. Upgrade steps:
[`MIGRATION.md`](MIGRATION.md#upgrading-to-220).

### Added

- `did_export_replay` writes the session as a folder whose `analysis.R`
  reruns it with R alone (no agent, Node or MCP server) and reports whether the numbers and
  text match the original (date-times masked). Data are copied only with `include_data`.
  It refuses to overwrite a folder it did not write, and on overwrite removes only its own
  files. On the MCP path the workflow exports one to `<runDir>/replay` and checks that the
  exported primary estimate is the one its report uses. The folder includes
  `specifications.md`, a table of every specification the session estimated. Continuous
  integration exports a `did::mpdta` session and reruns it on Linux with the current CRAN
  releases.
- `did_robustness` (the 18th tool) reruns the main specification with one choice changed
  per row: the other estimators; for `cs` the comparison group, anticipation and estimation
  method; without covariates; unit or assignment-level clustering; and, on request, the
  sample without each treated cohort. Each row says whether it keeps the main target
  (`same_target`: the same treated cohorts at each post-treatment event time); a row
  without a cohort does not, nor does an `anticipation` row that leaves out an early cohort.
  The summary gives the range, sign changes and the rows whose 95% interval lies
  differently with respect to zero, separately for the rows that keep the target and the
  rest, and the notes say how to read them. A contract test checks every row against a
  direct estimate. The step 3 guide has the same grid as an R recipe for the
  code-generation path, and the workflow runs it on its primary estimator with the
  estimate's own arguments, checks that the first row reproduces the estimate, and reports
  the grid in full.
- `did_profile_design` returns `assignment_levels`: the columns that group units more
  coarsely than the unit and hold one treatment timing per group, such as a state.
- Estimates carry `clusters` (cluster counts, treated clusters by cohort, whether
  clustering was applied) and `event_composition` (cohorts, treated units and treated
  clusters at each event time), with a note when fewer than 10 clusters are treated overall
  or at some event time. Both describe the estimator's own sample: for `cs` the rows `did`
  kept, for `staggered` the rows its balancing keeps (each says how many units were left
  out), and for `sa` the rows `feols` used. The estimates are those of the packages called
  directly.
- `did_honest_sensitivity` returns `target_estimate`, `target_se` and `notes`; a note
  appears when the estimator's own standard error for the overall ATT exceeds 1.2 times
  `target_se`. Each detectable slope from `did_power_analysis` has `implied_bias`, the bias
  in the target if that trend continued after treatment, and `bias_ratio`, its size
  relative to the target estimate.
- Setup checks: `./install.sh --check` reports what is installed and what is missing and
  writes nothing; `did_ping` returns `setup`, the missing R packages and the command that
  installs them.
- The README says what reaches the model provider and how many subagents a workflow run
  uses. The [`mpdta` example](docs/examples/mpdta/) is regenerated with state clustering
  and includes its replay folder.
- This changelog, a [contributing guide](CONTRIBUTING.md), and issue forms for numeric
  discrepancies, install problems and other bugs.
- [Setup notes for other clients](docs/other-clients.md): OpenAI Codex, Cursor (now Grok
  Build), Antigravity CLI, Gemini CLI, VS Code with GitHub Copilot and Claude Desktop, each
  running the single-file server.
- Checks that the documentation keeps up with the code: `scripts/doc-claims.test.mjs`
  fails when a tool list or count, an estimator count or the lock file's version disagrees
  with the code, and `mcp/scripts/test-guide-recipes.R` runs the step guides' R recipes (the
  Callaway–Sant'Anna covariance and the robustness grid) against the MCP and the packages.

### Changed

- **Breaking.** HonestDiD bounds the overall ATT by default. The default `target` of
  `did_honest_sensitivity` is now `overall_att`: the post-period effects weighted by the
  treated units at each event time, which for Callaway–Sant'Anna equals `did`'s simple
  aggregation. 2.1 used `post_average`, an equal-weight average, so a report could pair its
  main estimate with sensitivity results for a different number. Breakdown values change.
  Pass `target: "post_average"` to reproduce 2.1. Event studies that do not record their
  composition still default to `post_average`.
- **Breaking.** Standard errors cluster at the level where treatment was assigned. The
  workflow's `clusterVar` now defaults to the first `assignment_levels` entry of the design
  profile instead of the unit id, and falls back to the unit id when no column qualifies.
  The skill tells the agent to pass the same column as `cluster_var`. Standard errors and
  intervals change. `did_estimate` itself still defaults to the unit id.
- `did_report` opens with a summary, states each estimate's estimand, comparison group and
  clusters, rounds the breakdown value down, and prints the sum of the negative TWFE weights
  with its sign.
- The workflow's report describes the TWFE diagnostics as the comparisons the regression
  makes, and its verdict comes with `conditionalStatements`.
- When an event window (`max_e`, or `max_post_periods` in Steps 4 and 5) leaves out post
  event times the estimate observes, the power analysis and HonestDiD label the target
  "overall ATT over the window only" and say how to include the event times left out.

### Fixed

- `did_power_analysis`, and `did_drdid` with `boot: true`, run under a seed (`seed`,
  default 20260101) and report the seed used. Unseeded, two power runs differed in the
  fourth digit. `did_drdid` is now tested against `DRDID::drdid`.
- Sun–Abraham's comparison group is reported as `nevertreated` when never-treated units
  exist; 2.1 said `never_or_last_cohort`. Callaway–Sant'Anna with
  `control_group = "nevertreated"` and no never-treated units reports
  `last_treated_cohort`, which is what `did` uses, and its note names that cohort as the
  comparison group instead of calling it a dropped single-unit cohort. The event study from `staggered` flags its
  normalized e = −1 row as the reference period. Rounding can leave a tiny residue in that row (R 4.6 on Linux does;
  R 4.5 on macOS gives exact zeros), so a negligible residue is set to exactly zero first, and the reference period is
  flagged and left out of the pre-trend tests on every platform.

### Known limitations

- HonestDiD holds the event-time weights fixed. With few treated clusters the cohort shares
  are uncertain, and the breakdown value can overstate robustness: on `mpdta` by state, its
  standard error is 0.0096 against 0.0171 from `did`. The tool notes this but does not
  correct it.
- Below 10 treated clusters the tools warn, but offer no wild cluster bootstrap or
  randomization inference.
- The real-data audits need six datasets that are not in the repository. They were not
  re-run for 2.1.0 or 2.2.0.
- Loading the workflow from the plugin (`/did-analysis:did-pipeline`) has not been tested
  end to end.

## 2.1.1 - 2026-12-09

Merged in [pull request #4](https://github.com/zhangxiany-tamu/DID/pull/4); not tagged yet.
Upgrade steps: [`MIGRATION.md`](MIGRATION.md#upgrading-to-211).

### Changed

- In the metadata of `did_estimate` with `estimator = "cs"`, `clustering_applied` is
  `false` only when a requested coarser cluster variable was not applied. Unit-level runs
  now report `true`.
- `reliability_notes` name the cohorts `did` leaves out: those first treated within the
  anticipation window, which it drops, and those first treated after the last period,
  which it uses as never treated. With `did` older than 2.5.0, a note recommends the update.

### Fixed

- The clustered Callaway–Sant'Anna covariance follows the installed `did`. From 2.5.0,
  `did` sums the influence function within clusters, with or without the bootstrap. 2.1.0
  kept the older rule: average within clusters, and cluster only with the bootstrap. With
  `did` 2.5.0 or later and a cluster variable coarser than the unit, the covariance that
  feeds the power analysis and HonestDiD did not match `did`'s standard errors. On `mpdta`
  by state, 2.1.0's standard errors were 0.99 to 1.72 times `did`'s with the bootstrap and
  0.63 to 1.88 times without it. Re-run such analyses. With older `did` the numbers do not
  change.

## 2.1.0 - 2026-12-09

Merged in [pull request #3](https://github.com/zhangxiany-tamu/DID/pull/3); not tagged yet.
The first release of the `did-mcp` server, the workflow and the plugin. The server and the
workflow were on `main` before without a version; the breaking changes are relative to
that code. Upgrade steps: [`MIGRATION.md`](MIGRATION.md#upgrading-to-210).

### Added

- The `did-mcp` server: 16 `did_*` tools that run the five steps in a persistent R
  process, with five heterogeneity-robust estimators, plots and a markdown report. Without
  the server, the skill writes the same steps as R code.
- The `did-pipeline` workflow: the five steps across subagents, with statistical, economic
  and artifact-QA review at each step and a report for a chosen audience.
  `reviewMode: "lite"` uses one combined reviewer per step.
- A Claude Code plugin and marketplace: `/plugin marketplace add zhangxiany-tamu/DID`, then
  `/plugin install did-analysis@did-analysis`. `install.sh` builds the server and registers
  it with `claude mcp add`.
- Docs for `contdid`, `triplediff`, `fect` and `DIDHAD`. Agents read the help installed with
  each R package (`skill/scripts/package-doc.R`), and one registry lists the packages for
  installation and for the workflow's checks.
- The [`mpdta` example](docs/examples/mpdta/) and [`CITATION.cff`](CITATION.cff).

### Changed

- **Breaking.** The workflow is `/did-pipeline`. As `/did-analysis` it clashed with the
  skill. `./install.sh` replaces the old link.
- **Breaking.** Tool arguments are validated: an unknown or misspelled argument returns an
  error instead of being ignored. `did_power_analysis` no longer accepts `alpha`, which it
  never used.
- **Breaking.** Callaway–Sant'Anna event studies use the universal base period
  (`base_period: "universal"`), so every coefficient is measured against period −1, as
  Steps 4 and 5 assume. Pre-period coefficients change.
- **Breaking.** HonestDiD bounds the average post-period effect by default
  (`target: "post_average"`). Before, it bounded the first post-period effect, HonestDiD's
  own default.
- The copied package manuals are retired; agents read the installed help instead.

### Fixed

These fixes come from the [2026-12-09 review](docs/maintenance/review-2026-12-09.md). They
change estimates, diagnostics and sensitivity results.

- Callaway–Sant'Anna event studies pass their full influence-function covariance to the
  power analysis and HonestDiD. The diagonal approximation made intervals about a third too
  narrow.
- The Step 4 guide no longer shifts the hypothesized trend by one period, and power and
  HonestDiD use the event study's own reference period.
- HonestDiD's breakdown value is the largest tested M̄ whose robust interval excludes zero.
  It was the first M̄ whose interval covered zero, one grid step too high.
- `did2s` keeps every cohort and its full covariance matrix; on `mpdta` it had dropped a
  cohort. BJS and `did2s` report their static ATTs instead of an unweighted mean over event
  times.
- Always-treated units are dropped. They had been recoded as never treated, which put
  treated units in the control group. Sun–Abraham without never-treated units uses the
  last-treated cohort as the control.
- TWFE diagnostics: the Goodman-Bacon forbidden share includes "Later vs Always Treated",
  and the negative-weight sum and σ_fe/|β| replace the negative-weight share, which could
  never reach the severe band.
- Covariates are interacted with time or refused, not dropped silently. Callaway–Sant'Anna
  bands are uniform and seeded.
- Results keep full precision. They were rounded to four decimal places, so a standard
  error of 4.56e-5 came back as 0. Concurrent calls no longer hang, each tool has its own
  time limit, and session handles survive a restart of the R worker.
- Earlier instructions put `did-mcp` in `~/.claude/settings.json`, where Claude Code does
  not look for MCP servers. Register it with `claude mcp add` or `./install.sh --yes`.
- Code in the step guides, quick starts and troubleshooting guide was corrected and re-run
  in R.

## 2.0.0 - 2026-04-23

Tag [`v2.0.0`](https://github.com/zhangxiany-tamu/DID/tree/v2.0.0). Upgrade steps:
[`MIGRATION.md`](MIGRATION.md#if-you-cloned-directly-into-claudeskillsdid-analysis).

### Added

- `install.sh`, which links `skill/` into `~/.claude/skills/did-analysis/`, and
  `MIGRATION.md`.

### Changed

- **Breaking.** The repository became a monorepo named `DID`, formerly `DID-skills`; GitHub
  redirects the old URL. The skill moved from the repository root to `skill/`, so a clone
  into `~/.claude/skills/did-analysis/` no longer loads it. Its content did not change
  apart from the version number. The `did-mcp` server was planned but not included.

## skill-v1.1.0-flat - 2026-04-09

Tag [`skill-v1.1.0-flat`](https://github.com/zhangxiany-tamu/DID/tree/skill-v1.1.0-flat):
skill version 1.1.0, the last with the skill at the repository root. It includes version
1.0.0 of 2026-02-11, which has no tag.

### Added

- The `did-analysis` skill: a five-step workflow in R (treatment structure, TWFE
  diagnostics, heterogeneity-robust estimation, pre-trend power, HonestDiD sensitivity),
  with step guides, a troubleshooting guide and docs for 17 R packages.
- Guidance from a Medicaid mortality analysis: clustering across estimators and the
  few-cluster problem, county units under state policies, and pre-trend bias judged
  relative to the ATT instead of by fixed slope thresholds.
- Maintainer files: a method matrix, a failure taxonomy, a backlog and a validation
  runbook.

### Changed

- `SKILL.md` became a short router; the detail lives in the step guides.

### Fixed

- Code in the guides: the period counts in the HonestDiD quick start, `if`/`else` chains
  that failed under `Rscript`, the Step 4 bias formula, and NULL handling in Step 5.
