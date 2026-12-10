# did-analysis Next Steps

This is the shortest maintainer handoff for the repo.

## Read These Files In Order

1. `BACKLOG.md`
2. `METHOD_MATRIX.md`
3. `VALIDATION_RUNBOOK.md`
4. `references/package-versions.md`
5. `PACKAGE_MAINTENANCE.md`
6. `references/did-troubleshooting.md`

## Current Goal

Keep the P0 workflow validation repeatable while keeping the repo skill-first.

## Immediate Priorities

1. Rerun the real-data audits once the six DID Examples datasets are in `validation-data/did-examples/`. They have not run since before 2.1.0, so the negative-weight bands, the cluster notes and the overall-ATT HonestDiD target have not met real data; the audits pin `target = "post_average"` to stay comparable.
2. Watch `staggered` (a P0 estimator) on CRAN: its check issues must be fixed before 2027-01-09 or it will be archived. See `BACKLOG.md` → Package Status and Updates for the fallback.
3. Run `node scripts/package-maintenance.mjs check` at the repo root after inventory or package-doc changes; `sync` regenerates the workflow inventory and package index. `check` also requires each documented package's quick start and `-additional.md` notes and rejects retired copied manuals. Read installed help instead of regenerating manual menus.
4. Upgrade the CRAN releases listed in `BACKLOG.md` one package at a time, rerun the affected audits, and only then update `references/package-versions.md`.
5. Run the Node 22 MCP checks after code changes: `npm run build`, `npm test`, `npm run smoke:all`, and `npm run smoke:recycle`.
6. Run the full validation audits after workflow or package-doc changes: `npm run validate:real`, `node scripts/audit-mcp-matrix.mjs`, and `node ../skill/scripts/audit-skill-recipes.mjs`.
7. Keep shared DID Examples preparation logic in `scripts/did-examples-lib.mjs` synchronized with both MCP and skill fallback audits.
8. Keep HonestDiD open-endpoint warnings visible, but treat recurring small-cohort / singular-VCOV / rank-deficiency warnings as expected data-design warnings unless they cause failed estimates.
9. Keep the `rgl.useNULL` workaround documented for DCDH-family packages unless a cleaner headless-runtime fix is confirmed.
10. Keep `SKILL.md` thin; move new detail into step guides, not back into the entry point.

## Required Working Style

- prefer the smallest documentation change that unlocks or restores a real workflow
- update `BACKLOG.md` when a workflow fails or priorities change
- use `FAILURE_BUCKETS.md` before deciding what to edit
- treat `METHOD_MATRIX.md` as the priority boundary and the single support ledger
- do not expand into broader package coverage unless repeated use justifies it

## Done Means

- the `P0` workflows in `VALIDATION_RUNBOOK.md` route correctly through the skill
- any failures are bucketed and documented
- version-tracking notes match the last validated cycle
- MCP tool maps in `SKILL.md`, `METHOD_MATRIX.md`, root `README.md`, and `mcp/README.md` remain synchronized
- `SKILL.md` remains a routing layer, not a second full manual
