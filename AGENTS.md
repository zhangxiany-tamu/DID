# Project: DID

This is a monorepo for modern Difference-in-Differences workflows in R. It has
three coordinated parts:

- `skill/` — the installable `did-analysis` skill. It contains Markdown guidance and
  optional R helpers for installed package help/API inspection, plus the package
  registry, runtime router, and maintainer docs needed by the skill.
- `mcp/` — the optional companion `did-mcp` server. It exposes the skill's
  core workflow as agent-callable tools backed by a TypeScript MCP server and a
  persistent R subprocess.
- `workflow/` — the `did-pipeline` dynamic workflow (`workflow/did-pipeline.js`,
  invoked as `/did-pipeline`; named apart from the `did-analysis` skill so the two
  never clash). A single plain-JS orchestration script that runs the full 5-step
  procedure across many subagents, with statistical + economic + artifact-QA
  review at every step (or one combined reviewer in lite mode) and an
  audience-tailored report. It prefers the `did_*` MCP tools when registered and
  falls back to the skill's R recipes.
- `.claude-plugin/` — the Claude Code plugin and marketplace manifests that ship
  all three parts together (the server runs from `mcp/bundle/did-mcp.mjs`).

## Contents

- [What This Repo Is](#what-this-repo-is)
- [What This Repo Is Not](#what-this-repo-is-not)
- [Repo Map](#repo-map)
- [Maintainer Read Order](#maintainer-read-order)
- [Editing Rules](#editing-rules)
- [Current State (2026-12-09)](#current-state-2026-12-09)

## What This Repo Is

- A knowledge base for modern Difference-in-Differences workflows in R.
- A root-managed monorepo whose installable skill lives under `skill/`.
- An optional MCP runtime that can execute the same workflow through `did_*`
  tools when registered with an MCP client.

## What This Repo Is Not

- Not an R package.
- Not a dataset repository.
- Not root-installable as a skill; install or symlink `skill/`, not the repo
  root.

## Repo Map

- `skill/SKILL.md` — thin runtime router; keep it concise.
- `skill/references/` — step guides, advanced methods, troubleshooting, and
  package docs.
- `skill/METHOD_MATRIX.md` — method/package priority tiers and MCP coverage.
- `skill/FAILURE_BUCKETS.md` — workflow failure taxonomy.
- `skill/BACKLOG.md` — current queue and maintenance rules.
- `skill/VALIDATION_RUNBOOK.md` — lean real-workflow validation prompts.
- `skill/NEXT_STEPS.md` — shortest maintainer handoff.
- `mcp/` — `did-mcp` TypeScript/R implementation, smoke tests, and MCP config
  example. `mcp/bundle/did-mcp.mjs` is the single-file build the plugin runs;
  rebuild it with `npm run bundle` after any change under `mcp/src/`.
- `workflow/did-pipeline.js` — the `did-pipeline` dynamic workflow script
  (plain JS); `workflow/did-pipeline.test.mjs` runs it with mocked agents;
  `workflow/README.md` documents its args, outputs, and agent topology.
- `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` — plugin
  install; check with `claude plugin validate --strict .`.
- `docs/examples/mpdta/` — the quick-start example output linked from the README.
- `scripts/did-examples-lib.mjs` — shared DID Examples CSV preparation helpers
  used by MCP and skill validation audits.
- `install.sh` — symlinks `skill/` into `~/.claude/skills/did-analysis/`, links
  `workflow/did-pipeline.js` into `~/.claude/workflows/`, builds `mcp/`, and
  registers `did-mcp` with `claude mcp add` (`./install.sh --help`).

## Maintainer Read Order

1. `skill/NEXT_STEPS.md`
2. `skill/BACKLOG.md`
3. `skill/METHOD_MATRIX.md`
4. `skill/VALIDATION_RUNBOOK.md`
5. `skill/SKILL.md`
6. Relevant step guides in `skill/references/`
7. `mcp/README.md` when changing MCP behavior

## Editing Rules

- Keep `skill/` self-contained: every path referenced by `skill/SKILL.md` must
  exist under `skill/` after `install.sh` symlinks it.
- Keep `skill/SKILL.md` as a router, not a second full manual.
- Edit package membership in `skill/references/package-registry.json`; run
  `node scripts/package-maintenance.mjs sync` and `check` to keep the package index
  and workflow inventory synchronized. Use installed help for API details.
- The observed API baseline is separate from validation evidence. Refresh it
  explicitly; update the version ledger only after workflow checks pass.
- Put new workflow detail in the relevant step guide, not back into
  `skill/SKILL.md`.
- Keep the MCP tool names in `mcp/src/server.ts` synchronized with the tool map
  in `skill/SKILL.md` and `skill/METHOD_MATRIX.md`.
- Read `*_quick_start.md` before `*-additional.md` when you need package-specific
  detail; use installed help (`skill/scripts/package-doc.R`) for API details.
- Do not add a new package without updating `skill/SKILL.md`, the relevant step
  guide, `skill/METHOD_MATRIX.md`, and the 2-file package doc set
  (`<pkg>_quick_start.md` and `<pkg>-additional.md`) when appropriate. Do not
  add copied package manuals; `package-maintenance.mjs check` rejects them.
- When a step guide, estimator, never-treated coding, MCP tool contract, or
  tracked package changes, keep `workflow/did-pipeline.js` in sync — its
  `STEP_GUIDE` paths, per-estimator conventions (in the SHARED block and the
  Step 3 prompt), the Step 4–5 definitions, and the `PACKAGES` list must match
  the skill and the `did_*` tools. Keep it plain JavaScript (no TypeScript
  annotations; no `Date.now()`/`Math.random()`/filesystem access in the script
  body — only its subagents do I/O).
- Keep versions in step: `mcp/package.json` (the server reads its version from
  it), `skill/SKILL.md` metadata, `.claude-plugin/plugin.json`, and
  `CITATION.cff`.
- Files over 100 lines must have a `## Contents` section with markdown-linked
  anchors.
- Prefer built-in package datasets or standard package examples in docs and
  validation notes.

## Current State (2026-12-09)

### Completed in 2.1.1

- `did` 2.5 compatibility. The Callaway–Sant'Anna clustered covariance follows the installed
  `did` in the MCP, the step guides and the workflow. From 2.5.0, `did` sums the influence
  function within clusters (over n²), with or without the bootstrap. Earlier versions average
  it within clusters (over G²) and cluster only with the bootstrap. This fixes the R
  contracts CI job, which installs the latest CRAN releases.

### Completed in 2.1.0

- Statistical fixes from the [2026-12-09 review](docs/maintenance/review-2026-12-09.md):
  Callaway–Sant'Anna event studies use the universal base period and carry their
  influence-function covariance (clustered as in `did`'s bootstrap); HonestDiD targets the
  average post-period effect, with the breakdown value defined as the largest M̄ whose robust
  interval excludes zero; pretrends and HonestDiD use the event study's own reference
  period; did2s keeps every cohort; BJS and did2s report static ATTs; the Bacon forbidden
  share includes "Later vs Always Treated"; always-treated units are dropped; Sun–Abraham
  without never-treated units uses the last-treated cohort as the control.
- MCP runtime: concurrent requests, full-precision JSON, per-tool time limits, write-through
  handle persistence, clean shutdown, strict argument validation through one tool registry,
  and a single-file bundle (`mcp/bundle/did-mcp.mjs`) for the plugin.
- Install: Claude Code plugin and marketplace manifests; `install.sh` registers `did-mcp`
  with `claude mcp add`; the workflow is renamed `did-pipeline` and has a lite review mode.
- Packages: contdid, triplediff, fect and DIDHAD added (P1); the copied full manuals are
  retired and `package-maintenance.mjs check` enforces the 2-file doc set.
- Validation tooling: one shared MCP client, a configurable examples directory, and CI on
  Node 22 and 24 plus an R contracts job.
- [`docs/examples/mpdta/`](docs/examples/mpdta/) holds the quick-start output, regenerated by
  its `generate.mjs`.

### Verified on 2026-12-09

- `npm run build`, `npm test` (87 tests), `npm run bundle`, `npm run smoke:all` (12 estimator
  contract groups, 22 inference contracts, core/estimator/edge smokes), `npm run smoke:recycle`
  and `npm run test:maintenance` (103 Node tests, registry check, package-doc test) all pass
  on Node 24 with R 4.5.2.
- `claude plugin validate --strict` passes for both manifests; `install.sh` was tested with
  scratch home directories.

### Known Limitations

- The real-data audits (`validate:real`, the MCP matrix and the skill recipe audit) need the
  six DID Examples datasets, which are not in the repository; they were not re-run for
  2.1.0. The new negative-weight severity bands have not met real data, so expected TWFE
  severities may need widening.
- `staggered` must fix CRAN check problems by 2027-01-09 or be archived; CI installs it
  from CRAN.
- contdid and triplediff are documented but not installed locally.
- Plugin loading of the workflow is untested: confirm `/did-analysis:did-pipeline` appears
  after a plugin install.
- `HonestDiD_quick_start.md` still relies on `HonestDiD:::sunab_beta_vcv`.
- `pretrends` and `synthdid` remain GitHub-only packages.
- Some advanced-method workflows remain code-generation only; use MCP tools for covered
  `did_*` workflow steps and fall back to step-guide R code outside that surface.
- `etwfe`, `gsynth`, `synthdid`, and `YatchewTest` remain outside the defended P0 audit path.

### Next Work

- Work through the [adoption review](docs/maintenance/adoption-review-2026-12-09.md):
  install path, a replay export, the `mpdta` example's estimands and clustering, and
  distribution.
- Re-run the real-data audits with the datasets, then refresh
  `skill/references/package-versions.md`.
- Keep `skill/METHOD_MATRIX.md`, `skill/SKILL.md`, and MCP tool registration in sync
  whenever a tool is added, renamed, or removed.
- Keep `skill/BACKLOG.md` evidence-driven rather than expanding scope speculatively.
- Keep `scripts/did-examples-lib.mjs` as the shared source for DID Examples
  validation-panel preparation across MCP and skill fallback audits.
