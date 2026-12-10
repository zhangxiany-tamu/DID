# Migration Guide

The repo formerly known as `DID-skills` (flat-layout, v1) is now `DID` (monorepo). The repo originally contained only the skill at the root; it has been restructured into a monorepo so an optional companion `did-mcp` server could be shipped alongside.

## Contents

- [Layout evolution](#layout-evolution)
- [Upgrading to 2.2.0](#upgrading-to-220)
- [Upgrading to 2.1.1](#upgrading-to-211)
- [Upgrading to 2.1.0](#upgrading-to-210)
- [If you cloned directly into `.claude/skills/did-analysis/`](#if-you-cloned-directly-into-claudeskillsdid-analysis)
- [If you used `git subtree`](#if-you-used-git-subtree)
- [If you never manually installed the skill](#if-you-never-manually-installed-the-skill)
- [Why the restructure](#why-the-restructure)
- [Tag reference](#tag-reference)

## Layout evolution

| Release | Layout | Contents |
|---|---|---|
| `skill-v1.1.0-flat` | Flat (skill at root) | Skill only. |
| `v2.0.0` | Monorepo (`skill/` + empty `mcp/` scaffold) | Skill relocated, MCP planned. |
| 2.1.0 | Monorepo + Claude Code plugin | Skill, full `did-mcp` server (16 tools), `did-pipeline` workflow, plugin and marketplace manifests. |
| 2.1.1 | Same | Follows the installed `did` (2.5 and later) when clustering the Callaway–Sant'Anna covariance. |
| 2.2.0 | Same | 18 tools (adds the replay export and the robustness grid), clustering at the assignment level, `install.sh --check`. |

Releases 2.1.0 and later have no git tag yet; see [Tag reference](#tag-reference).

Skill content between `skill-v1.1.0-flat` and `v2.0.0` was relocated, not modified. After `v2.0.0` the skill's `references/` guides received targeted fixes (notably `print(panelview(...))` and the Sun-Abraham label parser) alongside the MCP build-out.

## Upgrading to 2.2.0

**HonestDiD's default target is now the overall ATT.** In 2.1, `did_honest_sensitivity`
analyzed the equal-weight average of the post-period effects (`post_average`), while the
estimators report the overall ATT, which weights each post-period event time by the
treated units observed there. A report could therefore pair its main estimate with
sensitivity results for a different number. The default target is now `overall_att`, the
post-period effects weighted by treated units; for Callaway–Sant'Anna it equals `did`'s
simple aggregation. It applies when the event study records its composition, which every
`did_extract_event_study` handle from 2.2.0 does; otherwise the default stays
`post_average`. Breakdown values change. To reproduce a 2.1 analysis, pass
`target: "post_average"`. The tool schema no longer declares a default target.

Results add `target_estimate`, `target_se` and `notes`. A note appears when the
estimator's own standard error for the overall ATT exceeds 1.2 times `target_se`. HonestDiD
holds the event-time weights fixed, so its intervals leave out the uncertainty in the
cohort shares, and the breakdown value may overstate robustness. On `mpdta` clustered by
state the two standard errors are 0.0171 (`did`, bootstrap) and 0.0096.

**Cluster at the level treatment was assigned.** `did_profile_design` returns
`assignment_levels`, the columns that group units more coarsely than the unit and hold one
treatment timing per group, and `assignment_note`. Pass that column as `cluster_var` to
`did_estimate` and `did_compare_estimators`. The skill and the workflow now do this by
default; the workflow's `clusterVar` used to default to the unit id. Estimates carry
`clusters` (cluster counts, treated clusters by cohort, and whether clustering was
applied) and `event_composition` (the cohorts, treated units and treated clusters at each
event time), with a note when fewer than 10 clusters are treated overall or at some event
time. `did_extract_event_study` handles carry both, plus `source_overall`, the source
estimate's overall ATT and standard error. The counts describe each estimator's own
sample: `cs` counts the rows `did` used (its balanced panel, without the periods it cannot
use) and `staggered` the rows its balancing keeps, both now saying how many units were left
out; cohorts `did` did not estimate, such as the last-treated cohort serving as the control,
and Sun–Abraham's last-treated control cohort count as untreated.

**Power analysis reports the bias.** Each detectable slope from `did_power_analysis` now
has `implied_bias`, the bias in the target if that linear trend continued after
treatment, and `bias_ratio`, its size relative to the target estimate. `target` takes the
same values as in `did_honest_sensitivity`. The power calculation uses a randomized
integral, so the tool now runs under a seed (`seed`, default 20260101) and reports
`seed_used`; unseeded, two runs differed in the fourth digit. `did_drdid` does the same
for its bootstrap (`boot: true`).

**Labels.** Sun–Abraham's comparison group is reported as `nevertreated` when
never-treated units exist (2.1 said `never_or_last_cohort`), and as
`last_treated_cohort` otherwise. The event study from `staggered` flags its normalized
e = −1 row as the reference period.

**Reports.** `did_report` opens with a summary, states each estimate's estimand,
comparison group and clusters, rounds the breakdown value down, and prints the sum of the
negative TWFE weights with its sign.

**New tools and checks.** `did_export_replay` writes the session as a folder whose
`analysis.R` reruns it with R alone and checks the numbers. `did_ping` returns `setup`,
which lists missing R packages and the command that installs them. `./install.sh --check`
reports what is installed and what is missing, and writes nothing.

**Workflow.** The `did-pipeline` verdict comes with `conditionalStatements`, the report
describes the TWFE diagnostics as the comparisons the regression makes, and on the MCP
path the run exports a replay folder to `<runDir>/replay` (`replayIncludeData` copies the
data into it).

## Upgrading to 2.1.1

**Clustered Callaway–Sant'Anna covariance follows the installed `did`.** `did` 2.5.0
changed clustering. It sums the influence function within clusters, the standard
cluster-robust form, and clusters with or without the bootstrap. 2.1.0 still used the rule
of `did` 2.3.0, which averages the influence function within clusters and clusters only
with the bootstrap. So with `did` 2.5.0 or later and a cluster variable coarser than the
unit, the covariance from `did_extract_event_study` differed from the standard errors `did`
reported. That covariance feeds the power analysis and HonestDiD. On `mpdta` clustered by
state, 2.1.0's standard errors were 0.99 to 1.72 times the cluster-robust ones of `did`
2.5.1 when the bootstrap was on (2.1.0 averaged within clusters), and 0.63 to 1.88 times
when it was off (2.1.0 ignored the clusters). Re-run such analyses. With older `did` the
results do not change, and the estimate now carries a note recommending the update.

In the metadata of `did_estimate` with `estimator = "cs"`, `clustering_applied` is now
`false` only when a requested coarser cluster variable was not applied; unit-level runs
report `true`, not `false` as in 2.1.0 with the bootstrap off. `reliability_notes` now
explains the cohorts that `did` leaves out: those first treated within the anticipation
window, which it drops, and those first treated after the last period, which it uses as
never treated.

## Upgrading to 2.1.0

**The workflow is now `/did-pipeline`.** It shared the name `did-analysis` with the skill,
so the two clashed as slash commands. `./install.sh` removes this repository's old
`~/.claude/workflows/did-analysis.ts` link and links `did-pipeline.js` instead.

**Fix the MCP registration.** Earlier instructions said to put `did-mcp` under
`mcpServers` in `~/.claude/settings.json`. Claude Code never reads MCP servers from that
file, so the server was not loaded. Delete that entry, then either run `./install.sh --yes`
or register the server yourself from the repository root:

```bash
claude mcp add did-mcp --scope user -e R_PATH="$(command -v Rscript)" -- node "$PWD/mcp/dist/index.js"
```

This writes `~/.claude.json`. Check it with `claude mcp get did-mcp`.

**New ways to install.** The repository is now a Claude Code plugin with its own
marketplace (`/plugin marketplace add zhangxiany-tamu/DID`, then
`/plugin install did-analysis@did-analysis`). If you switch to the plugin, remove the old
links and server entry first so nothing loads twice:

```bash
rm -f ~/.claude/skills/did-analysis ~/.claude/workflows/did-analysis.ts ~/.claude/workflows/did-pipeline.js
claude mcp remove did-mcp --scope user
```

`install.sh` now works without a terminal: it links the skill and workflow and prints the
remaining steps. `--yes` builds the server with `npm ci` and registers it; `--no-mcp`,
`--no-register` and `--r-path PATH` are also available (`./install.sh --help`).

**Tool contract changes.** Arguments are now validated, so a misspelled argument returns an
error instead of being ignored. `did_estimate` gains `base_period` (default
`"universal"`) and `seed`. `did_honest_sensitivity` gains `target` (default
`"post_average"`) and `l_vec`, and `breakdown_M` is now the largest tested M whose robust
confidence interval excludes zero, reported with `breakdown_censored` and
`significant_original`. `did_power_analysis` no longer accepts `alpha`. Details are in
[`mcp/README.md`](mcp/README.md#tool-contract-changes-in-210).

**Re-run earlier analyses.** These defaults and the other corrections from the
[2026-12-09 review](docs/maintenance/review-2026-12-09.md) change some estimates,
diagnostics and sensitivity results. Re-run affected analyses rather than comparing old and
new output as though they used the same methods.

**Package maintenance.** Existing skill and MCP install paths and tool names are unchanged.
Keep the whole `skill/` directory when copying it: `scripts/package-doc.R`,
`package-status.R`, and the registry support installed-version documentation and
provenance. The [maintenance guide](skill/PACKAGE_MAINTENANCE.md) explains the commands.

Routine workflows now inspect installed packages offline in one task. The
`skipPackageCheck` argument remains available. The `implementation.json`
`packageScan` record now contains `environmentChanges`, `upstreamChecked: false`,
and `checks`; consumers should stop reading `updatesAvailable` and `docsDrifting`.

BJS now normalizes known never-treated units to zero. Generated legacy finite
sentinels are recovered within MCP/RDS handles (the R helper now requires
`time_var` when creating a finite sentinel); CSV exports lose this metadata,
so explicitly restore never-treated identity before re-importing them. did2s
now preserves its matched full covariance matrix, which can change power and
sensitivity results. Re-run affected analyses rather than comparing old and new
inference as though they used the same covariance approximation.

## If you cloned directly into `.claude/skills/did-analysis/`

Old install:

```bash
git clone https://github.com/zhangxiany-tamu/DID-skills ~/.claude/skills/did-analysis
```

That layout is frozen at tag `skill-v1.1.0-flat`. To upgrade:

```bash
# 1. Remove the old skills directory (files are all on the remote; safe to delete)
rm -rf ~/.claude/skills/did-analysis

# 2. Clone the new repo anywhere (not inside .claude/skills)
git clone https://github.com/zhangxiany-tamu/DID.git ~/src/DID
cd ~/src/DID

# 3. Run the installer
./install.sh
```

The installer symlinks `skill/` into `~/.claude/skills/did-analysis/` so the skill still loads from the expected path. Alternatively, skip steps 2–3 and install the plugin as described above.

## If you used `git subtree`

Old usage:

```bash
git subtree add --prefix=.claude/skills/did-analysis \
  https://github.com/zhangxiany-tamu/DID-skills.git main --squash
```

For v2, point the subtree at the new repo's `skill/` subfolder. Easiest option is to switch to a plain subrepo or manual copy since `git subtree` does not natively support subdirectory pulls. Alternatively, pull the `skill-v*` tags from the `DID` repo and continue using the subtree pattern.

## If you never manually installed the skill

The GitHub URL `DID-skills` auto-redirects to `DID` (GitHub handles renames transparently). Your Claude Code setup is likely unaffected. Just update bookmarks.

## Why the restructure

To add the `did-mcp` server alongside the skill without polluting the skill's install path or complicating downstream workflows. The skill contains Markdown guidance and optional R helpers, and still installs via a single symlink. The MCP is opt-in.

## Tag reference

- `skill-v1.1.0-flat` — last flat-layout tip. Use this if you need the pre-restructure code.
- `v2.0.0` — first monorepo release. Skill content unchanged from `skill-v1.1.0-flat`; only relocated to `skill/`. Includes an empty `mcp/` scaffold; no tools registered yet.
Releases 2.1.0, 2.1.1 and 2.2.0 have no tag yet. Until they do, 2.1.0 is the commit that
merged pull request #3 (`007ea4a`) and 2.1.1 the commit that merged pull request #4
(`d5f855c`). What each release contains:

- 2.1.0 — full `did-mcp` server: session/ping, Step 1 (load/check/profile/plot-rollout/recode), Step 2 (TWFE diagnostics), Step 3 (five estimators + compare + extract), Step 4 (power), Step 5 (HonestDiD), plus `did_plot` / `did_drdid` / `did_report`; the `did-pipeline` workflow (renamed from `did-analysis`); the Claude Code plugin; the statistical and runtime fixes from the 2026-12-09 review.
