# Adoption Review (2026-12-09)

Goal: make this the most used and most useful agentic toolkit for difference-in-differences.
Sources:

- An outside review by GPT-6 Pro (highest effort) of a bundle of the public docs: the README,
  `skill/SKILL.md`, `skill/METHOD_MATRIX.md`, the MCP and workflow READMEs, the `mpdta`
  example, and the current-state section of `AGENTS.md`.
- A survey of competing agent tools and of the places where such tools are found.
- Checks of both against the repository. Each point below says whether it was checked.

## Contents

- [Where the repo stands](#where-the-repo-stands)
- [What would stop a practitioner](#what-would-stop-a-practitioner)
- [Ranked changes](#ranked-changes)
- [Methods practitioners will expect](#methods-practitioners-will-expect)
- [Distribution](#distribution)
- [What to cut or simplify](#what-to-cut-or-simplify)
- [Proposed order](#proposed-order)

## Where the repo stands

The repository has 3 stars and no release page. Competing tools on 2026-12-09:

| Tool | Stars | What it is | Compared with this repo |
|---|---|---|---|
| [diff-diff](https://github.com/igerber/diff-diff) | 418 | Python library with an agent guide | Broader methods, benchmarked against R; estimators rewritten in Python; no MCP server |
| [StatsPAI](https://github.com/brycewang-stanford/StatsPAI) | 398 | Python library, MCP server, Claude plugin | In the official MCP Registry, has a JOSS paper; DiD is a small part |
| [claude-code-my-workflow](https://github.com/pedrohcgs/claude-code-my-workflow) | 1,775 | Sant'Anna's Claude Code template | Removed its DiD event-study skill on 2026-08-22; DiD guidance now waits for the owner's sign-off |
| [everyday-causal-skills](https://github.com/RobsonTigre/everyday-causal-skills) | 86 | Plugin for 5 agents | Writes code but has no estimator tools; companion to a free book |
| [rmcp](https://github.com/finite-sample/rmcp), Posit [mcptools](https://github.com/posit-dev/mcptools) | 218, 208 | Generic R over MCP | No DiD logic |

The distinctive position: this repo runs the canonical R packages themselves, carries the
full event-study covariance into pretrends and HonestDiD, and records provenance. A search
of the official MCP Registry for "difference" returns nothing, and awesome-mcp-servers
lists no DiD server; StatsPAI, a general library that covers DiD, is in the registry.

## What would stop a practitioner

All five were checked against the files.

1. **Install uncertainty.** The README offers several install routes. Plugin users still
   install the R packages separately, and `AGENTS.md` lists plugin loading of the workflow
   as untested.
2. **No standalone replay.** A run leaves reports and metadata but no `analysis.R` that a
   coauthor can rerun without an agent. The workers use `Rscript --vanilla`
   (`mcp/src/engine/RWorker.ts`), so a project's renv library is not used unless set up.
3. **Stronger claims than the diagnostics support.** The README says the TWFE diagnostics
   show "whether a two-way fixed-effects regression can be trusted"; weight diagnostics
   describe comparisons, not bias. Five estimators that agree share the same data, so they
   are not five confirmations.
4. **The example mixes estimands.** The headline CS ATT is -0.040, `did`'s simple
   aggregation (post-treatment cells weighted by cohort size). HonestDiD analyses the
   equal-weight average of e = 0..3, `did`'s dynamic aggregation, which is -0.077. The breakdown value is 0.476 in the example README and 0.477 in `report.md`;
   `report.md` prints the negative-weight sum as +0.01085. The `mpdta` treatment is assigned
   by state, but the example clusters by county (`clusterVar` defaults to the unit id).
5. **Unknown cost and data flow.** The workflow README gives agent counts (about 35 in
   full mode, 24 in lite) but no measured time or cost, and does not say which outputs
   reach the model provider.

## Ranked changes

GPT-6 Pro's ranking, with effort:

| # | Change | Effort |
|---|---|---|
| 1 | One install path that reaches the example result, plus a prerequisite checker; test on clean macOS, Windows and Linux | Medium |
| 2 | Export a replay bundle from every run: `analysis.R`, the resolved specification, the package versions, seeds and input checksums | Large |
| 3 | Make the design and estimand explicit before estimation (assignment level, comparison group, weights, aggregation target), and carry them into every report | Medium |
| 4 | Recruit 10-15 pilot users on their own projects; track install, own-data run, handoff to a coauthor, return use | Medium |
| 5 | Rewrite the flagship report around the question, estimand, estimate, figure and sensitivity; move handles to an appendix | Medium |
| 6 | Publish a dated validation report per release, with public fixtures; compare agent with and without the toolkit | Medium |
| 7 | Make a cheap default run: one primary estimator plus a justified comparison, checks in code, one review | Medium |
| 8 | Close data and inference gaps: `.dta` import, repeated cross sections, assignment-level and few-cluster inference, sample accounting | Large |
| 9 | Test in Posit Assistant (RStudio, Positron), which reads the same plugin format; publish a tested compatibility table | Medium |
| 10 | Teaching and replication examples: a state policy with state clustering, a repeated cross section, a design the tool refuses | Medium |

Two qualifications. Comparing estimators is a strength; the cost comes from the number of
agents, not from `did_compare_estimators`, which is one tool call. And an outside thesis
project ([review](https://github.com/fcarva/projeto-pesquisa/blob/main/docs/did-analysis-aderencia.md),
2026-09-21) found plausible but wrong output for a single-date continuous-dose design, so
showing refusals (item 10) also builds trust.

## Methods practitioners will expect

GPT-6 Pro's ranking by demand, unverified against users:

1. Assignment-level and few-cluster inference, with cluster counts shown.
2. Repeated cross sections and survey weights in the multi-period workflow.
3. Event-study composition: cohorts contributing to each horizon, and balanced windows
   (`did::aggte(balance_e = )`).
4. Covariate overlap and extreme-weight diagnostics.
5. Sample accounting per estimator, missing-data rules, `.dta` and date handling.
6. Multiple outcomes and prespecified subgroups.
7. Tested execution for reversible and continuous treatments (DIDmultiplegtDYN, fect,
   contdid are documented only).
8. Triple differences (`triplediff`), 9. synthetic DiD, 10. power for the treatment effect
   (minimum detectable effect), 11. spillovers and concurrent policies.

## Distribution

| Channel | How | Status |
|---|---|---|
| GitHub metadata | Topic `difference-in-differences` (449 repos use it; the current `difference-in-difference` has 12), plus `mcp-server`, `claude-code-plugin`, `rstats`; a release; a homepage | Owner |
| [Official MCP Registry](https://registry.modelcontextprotocol.io) | `mcp-publisher` with an npm package that declares `mcpName`; Glama and others pull from it | Owner; preview service |
| [awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers) | PR with a Glama badge | After the registry |
| Anthropic plugin directory | Submission form at claude.ai/directory/manage | Owner |
| Posit Assistant | Users add `owner/repo`; hooks and agents do not run there | Test first |
| [skills.sh](https://skills.sh) | `npx skills add`; ranked by installs | Test first |
| awesome lists | [awesome-claude-code](https://github.com/hesreallyhim/awesome-claude-code) (issue form), [awesome-claude-skills](https://github.com/ComposioHQ/awesome-claude-skills), [awesome-ai-for-economists](https://github.com/hanlulong/awesome-ai-for-economists), [awesome-causal-inference](https://github.com/matteocourthoud/awesome-causal-inference), [Naqvi's DiD site](https://asjadnaqvi.github.io/DiD/), R Weekly | PRs or forms |
| Method authors | Ask Callaway, Sant'Anna, Roth or Butts to review; Sant'Anna's template now has no vetted DiD skill | Owner |
| Writers and courses | Cunningham's Substack, Goldsmith-Pinkham's series, Békés's AI course | Pitch with a finished example |
| useR! 2027 | Santiago, 20-23 July 2027; proposals 15 December 2026 to 30 January 2027; talks 15 minutes, tutorials 2-3 hours (checked on the conference site) | Owner |
| JOSS, R Journal | Later: JOSS wants over six months of public development and research use | Later |

A Chinese README may help: the largest econ skill collection
([AERS](https://github.com/brycewang-stanford/Auto-Empirical-Research-Skills), 5.5k stars)
defaults to Chinese.

## What to cut or simplify

- Run one primary estimator plus a justified comparison by default; keep the full set as an
  option.
- Make the Bacon decomposition optional, for judging a legacy TWFE regression.
- State the verdict as conditional statements (estimate, precision, margin, sensitivity,
  open assumptions) beside the label; a passed pre-test does not validate identification.
- Report the detectable pre-trend slope in outcome units per period rather than as a rating.
- Move package inventory, file copying and checks from agents into code.
- Generate one support ledger (tested, documented only, unsupported) instead of three
  overlapping lists in `METHOD_MATRIX.md`, `SKILL.md` and `AGENTS.md`.
- Move maintainer and migration material off the README front page.
- Say the five steps are this toolkit's workflow informed by Roth, Sant'Anna, Bilinski and
  Poe (2023), whose Table 1 is a conditional checklist rather than this sequence.

## Proposed order

1. **This week (owner):** metadata and a v2.1.1 release; registry and directory
   submissions; awesome-list PRs.
2. **Next two weeks:** fix the example (state clustering, both ATTs named, one rounding
   rule, signed weights); a README front page that goes install, first result, limitations,
   help; plugin install tested on a clean machine and in Posit Assistant.
3. **Before 30 January 2027:** the replay bundle, a cheaper default run, a validation
   report page, 10 pilot users, and a useR! 2027 proposal.
4. **Later:** repeated cross sections, assignment-level inference, effect-size power, an R
   package for the deterministic core (R-universe), then JOSS.
