# did-analysis: modern Difference-in-Differences for Claude Code

[![Portable checks](https://github.com/zhangxiany-tamu/DID/actions/workflows/checks.yml/badge.svg)](https://github.com/zhangxiany-tamu/DID/actions/workflows/checks.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Give Claude Code a panel dataset and it runs a modern Difference-in-Differences analysis
in R. The five steps are this toolkit's workflow, informed by the practical guidance in
Roth, Sant'Anna, Bilinski and Poe (2023):

1. **Design profile.** Treatment cohorts, never-treated units, panel problems, and the
   level at which treatment was assigned (a state, say), which sets how standard errors
   cluster.
2. **TWFE diagnostics.** The Goodman-Bacon decomposition and negative-weight checks show
   which comparisons a two-way fixed-effects regression makes. They describe the
   regression; they do not measure its bias.
3. **Robust estimates.** Callaway–Sant'Anna, Sun–Abraham, imputation (Borusyak–Jaravel–Spiess),
   two-stage DiD (Gardner) and Roth–Sant'Anna, side by side, each with its estimand,
   comparison group and number of treated clusters. They share the data and the
   parallel-trends assumption, so agreement is a robustness check, not independent
   confirmation.
4. **Pre-trend power.** The linear pre-trend the pre-test would detect, in outcome units,
   and how much that trend would bias the estimate if it continued after treatment.
5. **Sensitivity.** HonestDiD intervals for the overall ATT: how large a violation of
   parallel trends the result survives.

Claude runs the R packages that implement each method, reads their output, and writes a
report. With the `did-mcp` server, each run can be exported as an `analysis.R` that a
coauthor reruns with R alone, without an agent. The result is a draft analysis for you to
check, not a substitute for judgment.

## Contents

- [Quick start](#quick-start)
- [Example output](#example-output)
- [Install](#install)
- [Run the full analysis as a workflow](#run-the-full-analysis-as-a-workflow)
- [What reaches the model provider](#what-reaches-the-model-provider)
- [What's in the repo](#whats-in-the-repo)
- [MCP tools](#mcp-tools)
- [Use with other agents](#use-with-other-agents)
- [Requirements](#requirements)
- [Cite](#cite)
- [For maintainers](#for-maintainers)
- [License](#license)

## Quick start

About five minutes once R 4.x, Node.js 22 or newer, and
[Claude Code](https://code.claude.com/docs/en/overview) are installed. The first install
of the R packages can take longer.

**1. Install** the skill, the workflow, the `did-mcp` server and the R packages, then
check the setup:

```bash
git clone https://github.com/zhangxiany-tamu/DID.git
cd DID
Rscript mcp/r/install_packages.R --required-only
./install.sh --yes
./install.sh --check
```

**2. Get the data.** `mpdta` ships with the `did` package: 500 US counties observed
2003–2007, with log teen employment (`lemp`). Counties are first treated, by a state
minimum-wage increase, in 2004, 2006 or 2007 (`first.treat`); 309 are never treated
(`first.treat = 0`). The county code's leading digits are the state, so add it:

```bash
mkdir -p ~/did-demo && cd ~/did-demo
Rscript -e 'd <- did::mpdta; d$state <- d$countyreal %/% 1000; write.csv(d, "mpdta.csv", row.names = FALSE)'
claude
```

**3. Ask Claude:**

```text
Analyze mpdta.csv with the did-analysis skill. The unit is countyreal, time is year,
the outcome is lemp, and first.treat is the first treated year (0 = never treated).
Run all five steps and finish with a short report.
```

**What comes back.** Claude loads the panel through the `did_*` tools and reports, step by step:

- the design: staggered adoption with three treated cohorts and a never-treated group,
  and treatment timing constant within state, so standard errors cluster by state;
- the comparisons a TWFE regression would make, including forbidden ones and negative
  weights;
- the overall ATT from several heterogeneity-robust estimators, with how many treated
  states each event time rests on, and an event-study plot;
- a robustness grid that reruns the main specification with one choice changed per row;
- the linear pre-trend the pre-test would detect with 50% and 80% power, and the bias it
  would cause;
- HonestDiD intervals for the overall ATT as the allowed violation of parallel trends
  grows, and the breakdown value where the interval first includes zero;
- a markdown report that pulls these together, and on request a replay folder.

Without the `did-mcp` server, Claude writes the same steps as R code for you to run.

## Example output

[`docs/examples/mpdta/`](docs/examples/mpdta/) holds the output of the quick-start
analysis of `mpdta`, with standard errors clustered by state: the report, its figures and
tables, and a [replay folder](docs/examples/mpdta/replay/) that reruns the analysis with
R alone. In brief:

- The five heterogeneity-robust estimators put the overall effect on log teen employment
  between −0.040 and −0.048, a fall of about 4 to 5 percent. Callaway–Sant'Anna gives
  −0.040, with a 95% CI of [−0.073, −0.006] from 29 state clusters, 13 of them treated.
- A robustness grid reruns the Callaway–Sant'Anna specification with one choice changed per
  row. The rows that keep its target, the other estimators included, stay between −0.048
  and −0.040, and no row changes sign. Without the 2004 cohort the estimate is −0.023, and
  `anticipation = 1`, which also leaves that cohort out, gives −0.045; both intervals
  include zero.
- Event times 2 and 3 rest on one treated state, so their standard errors are unreliable.
- The pre-test has little power: a linear pre-trend it misses half the time would, if it
  continued, bias the overall ATT by 89% of the estimate.
- HonestDiD: the interval for the overall ATT excludes zero only while each post-treatment
  change in the violation of parallel trends stays below 0.39 times the largest such
  change before treatment. That value likely overstates robustness: HonestDiD holds the
  cohort weights fixed, which gives a standard error of 0.0096, against 0.0171 from `did`.

![Callaway–Sant'Anna event study of mpdta](docs/examples/mpdta/event-study.png)

## Install

The quick start's path (clone, install the R packages, `./install.sh --yes`) is the
tested one. The installer symlinks `skill/` into `~/.claude/skills/did-analysis/` and
`workflow/did-pipeline.js` into `~/.claude/workflows/`. With your consent (or `--yes`) it
builds `mcp/` with `npm ci && npm run build` and registers the server at user scope.
Without a terminal and without `--yes` it skips the build and prints the remaining
commands. Other options: `--no-mcp` (skill and workflow only), `--no-register` (build,
then print the registration command), `--r-path PATH`, and `--help`.

**Check the setup.** `./install.sh --check` reports Node.js, Rscript, the required R
packages, the `did-mcp` build, the skill and workflow links and the server registration,
with a fix for each missing item. It writes nothing; when the `claude` CLI is on your PATH,
the registration check (`claude mcp get did-mcp`) starts the server once to test it. Inside
Claude Code, the `did_ping` tool reports the same R package check and the command that
installs what is missing.

Pick one install method: installing more than one gives you two copies of the skill and
of every `did_*` tool. The alternatives:

**Claude Code plugin.** In Claude Code:

```text
/plugin marketplace add zhangxiany-tamu/DID
/plugin install did-analysis@did-analysis
```

The plugin brings the skill, the workflow and the `did-mcp` server, which it runs from a
prebuilt file, so there is no npm step. It still needs Node.js 22 or newer on your `PATH`
and the R packages, which a plugin cannot install: ask Claude to run `did_ping`, whose
`setup` field lists any missing packages and the `Rscript` command that installs them
from the plugin's own copy of the installer. If `Rscript` is not on your `PATH`, give its
absolute path with `/plugin configure did-analysis@did-analysis`, or at install time with
`claude plugin install did-analysis@did-analysis --config r_path=/path/to/Rscript`.
Plugin components are namespaced: the server shows in `/mcp` as
`plugin:did-analysis:did-mcp`, the skill as `/did-analysis:did-analysis`, and the workflow
as `/did-analysis:did-pipeline`. Loading the workflow from the plugin has not been tested
end to end yet.

**Register the server by hand.** Claude Code reads MCP servers from `~/.claude.json`
(written by `claude mcp add`) and from a project's `.mcp.json`; it does not read them from
`~/.claude/settings.json`. From the repository root, after building `mcp/`:

```bash
claude mcp add did-mcp --scope user -e R_PATH="$(command -v Rscript)" -- node "$PWD/mcp/dist/index.js"
```

Check it with `claude mcp get did-mcp`. For a project-scoped `.mcp.json`, see
[`mcp/mcp-config.example.json`](mcp/mcp-config.example.json).

**Skill only (no MCP):**

```bash
ln -s "$(pwd)/skill" ~/.claude/skills/did-analysis
```

## Run the full analysis as a workflow

For a hands-off, reviewed run, use the `did-pipeline`
[dynamic workflow](https://code.claude.com/docs/en/workflows) instead of a conversational
request. On the quick-start data:

```text
Run the did-pipeline workflow with args: {
  "data": "/absolute/path/to/mpdta.csv",
  "idVar": "countyreal", "timeVar": "year", "outcomeVar": "lemp",
  "gvar": "first.treat", "neverTreatedSourceCoding": "0",
  "audience": "economists"
}
```

It inspects the installed R package environment offline, runs all 5 steps with three
independent reviewers per step (statistical, economic, artifact-QA) looping until no
blocking issue remains, audits every generated CSV, figure and table for consistency,
then writes an audience-tailored `report.md` (plus `implementation.json`, all
intermediates and a replay folder) under `analyses/<slug>/`. Watch progress with
`/workflows`. Full details, args and outputs are in
[`workflow/README.md`](workflow/README.md).

**Cost.** A run with no revisions uses about 35 subagents in full review mode and 24 with
`"reviewMode": "lite"` (one combined reviewer per step); the worst cases at the default
round limits are about 81 and 36. Time and token cost have not been measured; expect far
more tokens than the conversational quick start, which makes a dozen tool calls.

You can also type `/did-pipeline` and describe the data (`/did-analysis:did-pipeline`
from the plugin). Dynamic workflows may need to be turned on in Claude Code's settings
(`/config`) first. Headless runs (`claude -p`, the Agent SDK) need a permission rule that
allows `Workflow`, or `Workflow(did-pipeline)`.

## What reaches the model provider

The R code runs on your machine, but Claude runs in the cloud. Whatever enters the
conversation is sent to the model provider (Anthropic, for Claude Code):

- everything a `did_*` tool returns: column names, cohort counts, estimates, tables,
  warnings, file paths and report previews;
- every file Claude reads or command output it sees, for example the first rows of your
  data if it prints them.

The `did_*` tools return summaries, not data rows; their warnings can name a few unit
identifiers (for example units whose treatment switches off). The workflow's prompts tell
its agents to print summaries, never data rows. Your data stay on your machine unless
Claude or an agent prints them anyway, so check the transcript when the data are sensitive. The replay folder holds a copy of the data
only when you ask for it (`include_data`). Check your data-use agreement before analyzing
restricted data with any cloud model.

## What's in the repo

| Path | What it is |
|---|---|
| `skill/` | Installable `did-analysis` skill: Markdown workflow guides, curated package recipes, and optional R helpers for installed help and API inspection. Includes the package registry, failure taxonomy, and validation runbook. |
| `mcp/` | Optional companion `did-mcp` server: a TypeScript MCP server and a persistent R subprocess. Exposes 18 `did_*` tools that run the skill's workflow end to end. |
| `workflow/` | The `did-pipeline` [dynamic workflow](https://code.claude.com/docs/en/workflows): one script that runs the five steps across many subagents, with statistical, economic and artifact-QA review at every step and an audience-tailored report. See [`workflow/README.md`](workflow/README.md). |
| `docs/examples/` | The quick-start example output and its replay folder. |
| `.claude-plugin/` | Claude Code plugin manifest and marketplace file: one install brings the skill, the server and the workflow. |
| `install.sh` | Links the skill and workflow into `~/.claude/`, optionally builds and registers `did-mcp`, and with `--check` reports what is missing. |
| `CITATION.cff` | How to cite this software. |
| `MIGRATION.md`, `CHANGELOG.md` | Upgrade notes and the changes in each release. |
| `CONTRIBUTING.md` | How to report a problem and how to contribute. |

The parts work independently or together:

- **Skill only**: the agent reads the guides and writes R code for you to run.
- **Skill + MCP**: the agent calls `did_*` tools to run the workflow and returns
  interpreted results, event-study plots, a narrative markdown report and a replay folder.
  The skill does not call the MCP directly: when `did-mcp` is registered, the `did_*`
  tools appear in the client's tool list, and `SKILL.md` tells the agent to prefer them
  and to fall back to R code when they are absent. The R backends under `mcp/r/` follow
  the recipes in `skill/references/did-step-*.md`, so both paths run the same methods.
- **Workflow**: runs the whole 5-step procedure as a reviewed, multi-agent pipeline that
  writes its outputs and a report to disk. It uses the `did_*` tools when the server is
  registered and falls back to the skill's R recipes otherwise.

## MCP tools

The server exposes 18 tools:

`did_ping`, `did_session`, `did_load_panel`, `did_check_panel`, `did_profile_design`, `did_recode_never_treated`, `did_plot_rollout`, `did_diagnose_twfe`, `did_estimate`, `did_compare_estimators`, `did_robustness`, `did_extract_event_study`, `did_power_analysis`, `did_honest_sensitivity`, `did_plot`, `did_drdid`, `did_report`, and `did_export_replay`.

`did_export_replay` writes the session as a folder with an `analysis.R` that a coauthor or
referee reruns with `Rscript analysis.R`, using only R and the R packages (no agent, Node
or MCP server); it reports whether every step reproduces the original numbers. The
skill's [`METHOD_MATRIX.md`](skill/METHOD_MATRIX.md) and [`SKILL.md`](skill/SKILL.md) say
which workflow each tool covers, and [`mcp/README.md`](mcp/README.md) documents each tool's
arguments and the contract changes in each release.

`did_robustness` reruns the main specification with one choice changed per row: the
estimator, the comparison group, anticipation, covariates, the estimation method, the
clustering level and, on request, the sample without each treated cohort. Each row says
whether it still estimates the main specification's target (leaving a cohort out does not),
and the summary gives, separately for the rows that keep the target and the rest, the range
of estimates, sign changes and the rows whose 95% confidence interval lies differently with
respect to zero. Fix the main specification first: choosing a row after seeing the grid is
specification searching. Every replay export also writes `specifications.md`, a
table of each specification the session estimated.

## Use with other agents

The MCP server is not Claude-specific. [`docs/other-clients.md`](docs/other-clients.md)
has setup notes for OpenAI Codex, Cursor (now Grok Build), Antigravity CLI, Gemini CLI,
VS Code with GitHub Copilot and Claude Desktop. Each client launches the single-file server,
with `R_PATH` pointing at your `Rscript` binary; it needs Node 22 or newer and no
`npm install`:

```bash
node /absolute/path/to/DID/mcp/bundle/did-mcp.mjs
```

Tool schemas are standard MCP JSON Schema, and
[`mcp/mcp-config.example.json`](mcp/mcp-config.example.json) has the usual `mcpServers`
block.

The skill is portable as context: agents without a Claude-style skill mechanism can load `skill/SKILL.md` and the `references/` guides as normal prompt context and prefer `did_*` tools when the MCP is registered. Native skill-install formats are client-specific; the bundled installer targets Claude Code's `~/.claude/skills/did-analysis/` layout.

## Requirements

- **R** 4.x with the packages appropriate to the workflow. The [package index](skill/references/package-index.md) distinguishes required, optional, and manually installed packages. Run `Rscript mcp/r/install_packages.R` for the core installation and best-effort optional packages (`--required-only` for the core set).
- **Node.js** 22 or newer, for the MCP server and the repository maintenance CLI.
- **Claude Code** or any MCP-compatible client, to use the skill interactively.

## Cite

If you use this software in research, please cite it. [`CITATION.cff`](CITATION.cff) has
the details, and GitHub's "Cite this repository" button formats them.

## For maintainers

Package documentation lookup, the package registry, the validation suites, regenerating
the example, and the migration from the old `DID-skills` layout are in
[`docs/maintainers.md`](docs/maintainers.md). Repository conventions are in
[`AGENTS.md`](AGENTS.md). What changed in each release is in [`CHANGELOG.md`](CHANGELOG.md).
To report a number that differs from the package called directly, an install problem or
another bug, or to contribute, see [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

MIT — see `LICENSE`.
