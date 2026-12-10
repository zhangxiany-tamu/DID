# Real-Data MCP Validation

## Contents

- [Data](#data)
- [Running](#running)
- [What Is Scored](#what-is-scored)
- [Reports and Failures](#reports-and-failures)
- [Validation Panel Notes](#validation-panel-notes)

## Data

The six DID Examples source CSVs are not distributed with this repository and
their public sources are not recorded here. Put a local copy in the gitignored
default folder `validation-data/did-examples/` at the repository root, or point
the audits elsewhere with `--examples-dir PATH` or `DID_EXAMPLES_DIR=PATH` (the
flag wins). Expected files:

- `medicaid-insurance/ehec_data.csv`
- `medicaid-mortality/county_mortality_data.csv`
- `teacher-bargaining/paglayan_dataset.csv`
- `divorce-laws/divorce_data.csv`
- `sentencing-laws/sentencing_data.csv`
- `bank-deregulation/bank_deregulation_data.csv`

A missing file stops the run before any server starts, with a message that lists
every missing file and the columns each one needs (`scripts/did-examples-lib.mjs`
holds the list).

## Running

```bash
cd mcp
npm run build
npm run validate:real -- --examples-dir /path/to/did-examples
node scripts/audit-mcp-matrix.mjs --examples-dir /path/to/did-examples
node scripts/validate-real-examples.mjs --scenario medicaid-insurance
```

`validate-real-examples.mjs` and `audit-mcp-matrix.mjs` share one engine
(`scripts/lib/`) and run the same checks; they differ only in report title and
file prefix. Options: `--output-dir`, `--scenario NAME` (repeatable or
comma-separated), `--server PATH` (or `DID_MCP_SERVER`) and `--help`. Set
`DID_MCP_VERBOSE=1` to echo the server's stderr.

## What Is Scored

Every dataset runs every `did_*` tool, including `did_export_replay`; each tool is one
PASS/FAIL cell. The expectations come from the single benchmark table `EXAMPLE_BENCHMARKS` in
`scripts/did-examples-lib.mjs`, scored by `scripts/audit-results.mjs`; the skill
fallback audit (`skill/scripts/audit-skill-recipes.mjs`) uses the same table,
scorers and settings (`AUDIT_SETTINGS`):

- Weights: `weights_var` is passed to every estimator except `staggered`
  (Medicaid insurance `W`, Medicaid mortality `pop_weight`, divorce `stpop`).
- Step 1: staggered timing and the declared never-treated group (bank
  deregulation keeps Iowa, its 1999 adopter, as the only never-treated unit).
- Step 2: TWFE `overall_severity` within the dataset's expected set.
- Step 3: all five estimators return a finite overall ATT (the only allowed
  failure is Sun-Abraham on bank deregulation); the CS overall ATT
  (`aggte(type = "simple")`, universal base period) meets the dataset's range
  and confidence-interval expectation. `did_robustness` varies the CS comparison group,
  anticipation and the clustering level around that estimate: its base row must equal
  the CS estimate, and every row that did not run must give a reason.
- Step 4: a detectable slope for target powers 0.5 and 0.8.
- Step 5: HonestDiD relative magnitudes on the SA event study, target
  `post_average` (first five post periods, at most five pre periods),
  `Mbarvec = 0, 0.5, 1, 1.5, 2, 3, 4, 5`. `breakdown_M` must follow the
  documented rule (0 when the original CI covers 0; the largest grid value,
  flagged `breakdown_censored`, when every robust CI excludes 0).

Before the first tool call the audit checks every argument it will send
against the schemas the server lists, so a renamed or removed argument stops
the run immediately.

## Reports and Failures

Reports go to the ignored `mcp/validation-output/` folder as
`audit-mcp-matrix-<RUN_ID>.{md,json}` or `real-datasets-<RUN_ID>.{md,json}`.
They are rewritten after every dataset and once more at the end, so a missing
build, missing data, a server that dies at startup or a crash part-way still
leaves a report with everything collected so far (`status`: `complete` or
`aborted`, plus `fatal_error`). When the server exits, every pending call fails
at once with its exit code and stderr tail; the next dataset starts a fresh
server. The exit status is 0 only when every cell passes.

## Validation Panel Notes

The audits prepare MCP-sized validation panels before loading them:

- Medicaid insurance: state-year panel, state identifiers mapped to numeric
  IDs, survey weights preserved, absorbing post-expansion treatment derived
  from first expansion year.
- Medicaid mortality: county mortality aggregated to a state-year panel with
  population-weighted mortality rates.
- Teacher collective bargaining: 1959-1990 state-year panel with finite log
  spending outcomes and absorbing collective-bargaining timing.
- Divorce laws: balanced 1968-1985 state-year subset, AK and OK excluded, and
  the sentinel (2000) or missing law year recoded as never treated.
- Sentencing enhancements: complete-state panel with finite log gun-robbery
  outcomes and absorbing first-treated year derived from adoption timing.
- Bank deregulation: Baker-style state-year sample through 1998 with positive
  Gini, logged; states that reformed before 1977 dropped; Iowa (1999) is the
  only never-treated unit.
