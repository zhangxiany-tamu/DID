# did-analysis: modern Difference-in-Differences for Claude Code

[![Portable checks](https://github.com/zhangxiany-tamu/DID/actions/workflows/checks.yml/badge.svg)](https://github.com/zhangxiany-tamu/DID/actions/workflows/checks.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Give Claude Code a panel dataset and it runs a modern Difference-in-Differences analysis
in R, following the five steps recommended by Roth, Sant'Anna, Bilinski and Poe (2023):

1. **Design profile.** Treatment cohorts, never-treated units and panel problems, and
   which methods fit the design.
2. **TWFE diagnostics.** Goodman-Bacon decomposition and negative-weight checks show
   whether a two-way fixed-effects regression can be trusted.
3. **Robust estimates.** Callaway–Sant'Anna, Sun–Abraham, imputation (Borusyak–Jaravel–Spiess),
   two-stage DiD (Gardner) and Roth–Sant'Anna, compared side by side.
4. **Pre-trend power.** How large a linear pre-trend the event-study pre-test would detect.
5. **Sensitivity.** HonestDiD bounds: how large a violation of parallel trends the result survives.

Claude runs the R packages that implement each method, reads their output, and writes a
report. The result is a draft analysis for you to check, not a substitute for judgment.

## Contents

- [Quick start](#quick-start)
- [Example output](#example-output)
- [Install](#install)
- [Run the full analysis as a workflow](#run-the-full-analysis-as-a-workflow)
- [What's in the repo](#whats-in-the-repo)
- [MCP tool surface](#mcp-tool-surface)
- [Use with other agents](#use-with-other-agents)
- [How the skill and MCP interact](#how-the-skill-and-mcp-interact)
- [Package documentation and maintenance](#package-documentation-and-maintenance)
- [Validation](#validation)
- [Requirements](#requirements)
- [Cite](#cite)
- [Migration from `DID-skills`](#migration-from-did-skills)
- [License](#license)

## Quick start

About five minutes once R 4.x, Node.js 22 or newer, and
[Claude Code](https://code.claude.com/docs/en/overview) are installed. The first install
of the R packages can take longer.

**1. Install** the skill, the workflow, the `did-mcp` server, and the R packages:

```bash
git clone https://github.com/zhangxiany-tamu/DID.git
cd DID
Rscript mcp/r/install_packages.R --required-only
./install.sh --yes
```

**2. Get the data.** `mpdta` ships with the `did` package: 500 US counties observed
2003–2007, with log teen employment (`lemp`). Counties are first treated in 2004, 2006 or
2007 (`first.treat`); 309 are never treated (`first.treat = 0`).

```bash
mkdir -p ~/did-demo && cd ~/did-demo
Rscript -e 'write.csv(did::mpdta, "mpdta.csv", row.names = FALSE)'
claude
```

**3. Ask Claude:**

```text
Analyze mpdta.csv with the did-analysis skill. The unit is countyreal, time is year,
the outcome is lemp, and first.treat is the first treated year (0 = never treated).
Run all five steps and finish with a short report.
```

**What comes back.** Claude loads the panel through the `did_*` tools and reports, step by step:

- the design: staggered adoption with three treated cohorts and a never-treated group;
- the TWFE diagnostics, with a severity rating for TWFE bias;
- ATT estimates from several heterogeneity-robust estimators, a table of how well they
  agree, and an event-study plot;
- the smallest linear pre-trend that the pre-test would detect with 50% and 80% power;
- HonestDiD confidence intervals as the allowed violation of parallel trends grows, and
  the breakdown value where the effect stops being significant;
- a markdown report that pulls these together.

Without the `did-mcp` server, Claude writes the same steps as R code for you to run.

## Example output

[`docs/examples/mpdta/`](docs/examples/mpdta/) holds the output of the quick-start
analysis of `mpdta`: the written report with its figures and tables. In brief, TWFE bias is
mild, and the five heterogeneity-robust estimators put the overall effect on teen employment
between −0.040 and −0.048 log points. The pre-period estimates are small and the effect grows
after treatment. But the effect stays significant only while, after treatment,
period-to-period changes in the violation of parallel trends stay below about half the
largest such change before treatment (breakdown M̄ = 0.476), so the skill rates the
evidence FRAGILE.

![Callaway–Sant'Anna event study of mpdta](docs/examples/mpdta/event-study.png)

## Install

Pick one method. Installing both gives you two copies of the skill and of every
`did_*` tool.

### Option 1: Claude Code plugin

In Claude Code:

```text
/plugin marketplace add zhangxiany-tamu/DID
/plugin install did-analysis@did-analysis
```

From a shell, the same is `claude plugin marketplace add zhangxiany-tamu/DID` followed by
`claude plugin install did-analysis@did-analysis`.

The plugin brings the skill, the workflow, and the `did-mcp` server, which it runs from a
prebuilt file, so there is no npm step. It still needs Node.js 22 or newer on your `PATH`
and the R packages. A plugin cannot install R packages; install them once from a copy of
this repository:

```bash
git clone --depth 1 https://github.com/zhangxiany-tamu/DID.git did-src
Rscript did-src/mcp/r/install_packages.R --required-only
```

If `Rscript` is not on your `PATH`, give its absolute path with
`/plugin configure did-analysis@did-analysis`, or at install time with
`claude plugin install did-analysis@did-analysis --config r_path=/path/to/Rscript`.

Plugin components are namespaced: the server shows in `/mcp` as
`plugin:did-analysis:did-mcp`, the skill as `/did-analysis:did-analysis`, and the workflow
as `/did-analysis:did-pipeline`.

### Option 2: clone and run `install.sh`

```bash
git clone https://github.com/zhangxiany-tamu/DID.git
cd DID
./install.sh            # asks before building did-mcp
./install.sh --yes      # builds and registers did-mcp without asking
```

The installer symlinks `skill/` into `~/.claude/skills/did-analysis/` and
`workflow/did-pipeline.js` into `~/.claude/workflows/`. With your consent (or `--yes`)
it builds `mcp/` with `npm ci && npm run build` and registers the server at user scope.
Without a terminal and without `--yes` it skips the build and prints the remaining
commands. Other options: `--no-mcp` (skill and workflow only), `--no-register` (build,
then print the registration command), `--r-path PATH`, and `--help`.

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
then writes an audience-tailored `report.md` (plus `implementation.json` and all
intermediates) under `analyses/<slug>/`. Watch progress with `/workflows`. The workflow
runs dozens of subagents, so it uses far more tokens than the conversational quick start.
Full details, args, and outputs are in [`workflow/README.md`](workflow/README.md).

You can also type `/did-pipeline` and describe the data. Pass `"reviewMode": "lite"` for one
combined reviewer per step instead of three, which cuts the number of subagents by about a
third. The workflow was called `did-analysis` before 2.1.0, the same name as the skill.

## What's in the repo

| Path | What it is |
|---|---|
| `skill/` | Installable `did-analysis` skill: Markdown workflow guides, curated package recipes, and optional R helpers for installed help and API inspection. Includes the package registry, failure taxonomy, and validation runbook. |
| `mcp/` | Optional companion `did-mcp` server — TypeScript MCP server + persistent R subprocess. Exposes 16 `did_*` tools that execute the skill's workflow end-to-end. |
| `workflow/` | The `did-pipeline` [dynamic workflow](https://code.claude.com/docs/en/workflows) — a single script that orchestrates the full 5-step analysis across many subagents, with statistical + economic + artifact-QA review at every step and an audience-tailored report. See [`workflow/README.md`](workflow/README.md). |
| `.claude-plugin/` | Claude Code plugin manifest and marketplace file: one install brings the skill, the server, and the workflow. |
| `scripts/did-examples-lib.mjs` | Shared validation-panel preparation helpers for MCP and skill fallback audits. |
| `scripts/package-maintenance.mjs` | Offline package status, observed API baselines, and generated inventory consistency. |
| `AGENTS.md` | Monorepo conventions and maintainer read order. |
| `install.sh` | Links the skill and workflow into `~/.claude/`, and optionally builds and registers `did-mcp`. |
| `CITATION.cff` | How to cite this software. |
| `MIGRATION.md` | Upgrade notes, including changes in 2.1.0. |

The parts work independently or together:

- **Skill only**: the agent reads the guides and writes R code for you to run.
- **Skill + MCP**: the agent calls `did_*` tools to run the workflow and returns
  interpreted results, event-study plots, and a narrative markdown report.
- **Workflow**: runs the whole 5-step procedure as a reviewed, multi-agent pipeline that
  writes its outputs and a report to disk. It uses the `did_*` tools when the server is
  registered and falls back to the skill's R recipes otherwise.

## MCP tool surface

The server exposes 16 tools:

`did_ping`, `did_session`, `did_load_panel`, `did_check_panel`, `did_profile_design`, `did_recode_never_treated`, `did_plot_rollout`, `did_diagnose_twfe`, `did_estimate`, `did_compare_estimators`, `did_extract_event_study`, `did_power_analysis`, `did_honest_sensitivity`, `did_plot`, `did_drdid`, and `did_report`.

The skill's `METHOD_MATRIX.md` and `SKILL.md` are the source of truth for which workflow
each tool covers. Argument changes in 2.1.0, such as the HonestDiD target parameter and
the stricter input checks, are listed in
[`mcp/README.md`](mcp/README.md#tool-contract-changes-in-210).

## Use with other agents

The MCP server is not Claude-specific. Any client that can launch a stdio MCP server can register `did-mcp` by running:

```bash
node /absolute/path/to/DID/mcp/dist/index.js
```

with `R_PATH` pointing at your `Rscript` binary. Tool schemas are standard MCP JSON Schema,
and [`mcp/mcp-config.example.json`](mcp/mcp-config.example.json) has the usual
`mcpServers` block.

The skill is portable as context: agents without a Claude-style skill mechanism can load `skill/SKILL.md` and the `references/` guides as normal prompt context and prefer `did_*` tools when the MCP is registered. Native skill-install formats are client-specific; the bundled installer targets Claude Code's `~/.claude/skills/did-analysis/` layout.

## How the skill and MCP interact

The skill does not call the MCP directly — the MCP client does. When `did-mcp` is
registered, tools named `did_*` appear in the client's tool list. `SKILL.md` instructs the
agent to prefer those tools when available and to fall back to R code generation when they
are not. The R backends under `mcp/r/` follow the R recipes in
`skill/references/did-step-*.md`, so both paths run the same methods.

See `skill/SKILL.md` for the routing logic and `mcp/README.md` for MCP build, configuration, and development details.

## Package documentation and maintenance

The curated guides explain which methods fit a design. For function arguments,
read the help installed with the R package used by the analysis:

```bash
Rscript skill/scripts/package-doc.R did
Rscript skill/scripts/package-doc.R did att_gt
```

The first command lists available help topics; the second reads one topic with
its version, library path, and recorded Git SHA. Help lookup needs only base R
and works without MCP or network access. Add `--lib /path/to/R/library` to select
a library explicitly.

One [registry](skill/references/package-registry.json) controls package inventory
and installation policy. From the repository root:

```bash
node scripts/package-maintenance.mjs status        # offline metadata comparison
node scripts/package-maintenance.mjs status --api  # also inspect relevant APIs
node scripts/package-maintenance.mjs check         # check generated inventories
node scripts/package-maintenance.mjs sync          # regenerate after registry edits
node scripts/package-maintenance.mjs snapshot      # explicitly replace observed baseline
```

Status returns exit code 1 when it finds drift or missing required packages.
API inspection loads installed namespaces; documentation lookup does not.
The observed baseline is separate from the last-validated version ledger and
never promotes an update to validated status. See the
[maintenance guide](skill/PACKAGE_MAINTENANCE.md) for the review and validation
process, including the standalone skill's JSON status command.

## Validation

The MCP's verification suite covers unit tests, statistical contract tests, smoke tests
for the core path, all five estimators and edge cases, and a real-data audit. From `mcp/`:

```bash
npm test                 # vitest unit tests
npm run build            # TypeScript build
npm run smoke:all        # statistical contracts + core/estimator/edge smokes
npm run smoke:recycle    # same core smoke path with forced R worker recycling
npm run validate:real    # real-data audit on the DID Examples datasets
```

`npm run validate:real` writes ignored reports under `mcp/validation-output/`. The six real
datasets are not distributed with this repository: put a local copy in
`validation-data/did-examples/` (gitignored) or pass `--examples-dir PATH`. See
[`mcp/REAL_DATA_VALIDATION.md`](mcp/REAL_DATA_VALIDATION.md) for the expected files and the
scenarios. Continuous integration runs the portable checks only: the unit, maintenance
and workflow tests, and the R contract tests.

An additional harness validates the skill's R code-gen fallback recipes:

```bash
cd skill && node scripts/audit-skill-recipes.mjs
```

The offline package-documentation checks run without downloading packages:

```bash
npm --prefix mcp run test:maintenance
node scripts/package-maintenance.mjs status --api
```

## Requirements

- **R** 4.x with the packages appropriate to the workflow. The [package index](skill/references/package-index.md) distinguishes required, optional, and manually installed packages. Run `Rscript mcp/r/install_packages.R` for the core installation and best-effort optional packages (`--required-only` for the core set). Installed-help lookup uses base R; JSON status also requires `jsonlite`.
- **Node.js** 22 or newer — required for the MCP server and the repository maintenance CLI.
- **Claude Code** or any MCP-compatible client — required only to use the skill interactively.

## Cite

If you use this software in research, please cite it. [`CITATION.cff`](CITATION.cff) has
the details, and GitHub's "Cite this repository" button formats them.

## Migration from `DID-skills`

This repo was previously `github.com/zhangxiany-tamu/DID-skills` with all skill files at
the repo root. The skill is now under `skill/` and the MCP lives under `mcp/`. The
flat-layout v1 is frozen at tag `skill-v1.1.0-flat`. See `MIGRATION.md` for upgrade steps
and for the changes in 2.1.0, including how to fix an MCP entry placed in
`~/.claude/settings.json`.

## License

MIT — see `LICENSE`.
