# Maintaining did-analysis

Material for maintainers and contributors, moved here from the front-page README. The
repository conventions and read order are in [`AGENTS.md`](../AGENTS.md); the shortest
handoff is [`skill/NEXT_STEPS.md`](../skill/NEXT_STEPS.md).

## Contents

- [Package documentation and maintenance](#package-documentation-and-maintenance)
- [Validation](#validation)
- [Regenerating the example](#regenerating-the-example)
- [Migration from `DID-skills`](#migration-from-did-skills)

## Package documentation and maintenance

The curated guides explain which methods fit a design. For function arguments, read the
help installed with the R package used by the analysis:

```bash
Rscript skill/scripts/package-doc.R did
Rscript skill/scripts/package-doc.R did att_gt
```

The first command lists available help topics; the second reads one topic with its
version, library path, and recorded Git SHA. Help lookup needs only base R and works
without MCP or network access. Add `--lib /path/to/R/library` to select a library
explicitly.

One [registry](../skill/references/package-registry.json) controls package inventory and
installation policy. From the repository root:

```bash
node scripts/package-maintenance.mjs status        # offline metadata comparison
node scripts/package-maintenance.mjs status --api  # also inspect relevant APIs
node scripts/package-maintenance.mjs check         # check generated inventories
node scripts/package-maintenance.mjs sync          # regenerate after registry edits
node scripts/package-maintenance.mjs snapshot      # explicitly replace observed baseline
```

Status returns exit code 1 when it finds drift or missing required packages. API
inspection loads installed namespaces; documentation lookup does not. The observed
baseline is separate from the last-validated version ledger and never promotes an update
to validated status. See the [maintenance guide](../skill/PACKAGE_MAINTENANCE.md) for the
review and validation process, including the standalone skill's JSON status command.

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

`npm run test:contracts` (part of `smoke:all`) runs four R suites in `mcp/scripts/`: the
estimator and inference contracts, the robustness grid contracts (each `did_robustness`
row against a direct estimate) and the step guide recipes (R blocks the guides ask an
agent to copy, run against the MCP and the packages). `npm run test:maintenance` includes
`scripts/doc-claims.test.mjs`, which fails when a document's tool list or tool count, an
estimator count or the lock file's version disagrees with the code, or when
`skill/SKILL.md` grows past 24,000 bytes.

`npm run validate:real` writes ignored reports under `mcp/validation-output/`. The six real
datasets are not distributed with this repository: put a local copy in
`validation-data/did-examples/` (gitignored) or pass `--examples-dir PATH`. See
[`mcp/REAL_DATA_VALIDATION.md`](../mcp/REAL_DATA_VALIDATION.md) for the expected files and
the scenarios. Continuous integration runs the portable checks only: the unit, maintenance
and workflow tests, and the R contract tests.

An additional harness validates the skill's R code-gen fallback recipes:

```bash
cd skill && node scripts/audit-skill-recipes.mjs
```

The offline package-documentation checks, the workflow tests and the `install.sh --check`
tests run without downloading packages:

```bash
npm --prefix mcp run test:maintenance
node scripts/package-maintenance.mjs status --api
```

## Regenerating the example

[`docs/examples/mpdta/`](examples/mpdta/) is regenerated from a tool session by its
`generate.mjs`, which also exports the replay folder and reruns it with R alone. Build the
server first, then run it from the repository root:

```bash
(cd mcp && npm ci && npm run build)
node docs/examples/mpdta/generate.mjs
```

Generate it with the current CRAN releases of the R packages, which is what a new user
installs; the README records the versions used.

## Migration from `DID-skills`

This repo was previously `github.com/zhangxiany-tamu/DID-skills` with all skill files at
the repo root. The skill is now under `skill/` and the MCP lives under `mcp/`. The
flat-layout v1 is frozen at tag `skill-v1.1.0-flat`. See
[`MIGRATION.md`](../MIGRATION.md) for upgrade steps and for the changes in each release,
including how to fix an MCP entry placed in `~/.claude/settings.json`.
