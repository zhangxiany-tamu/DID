# Contributing

This guide covers reporting a problem, proposing a package or method, and preparing a pull
request. The repository has four parts that share one version: the `did-analysis` skill
(`skill/`), the `did-mcp` server (`mcp/`), the `did-pipeline` workflow (`workflow/`) and
the Claude Code plugin (`.claude-plugin/`). Repository conventions are in
[`AGENTS.md`](AGENTS.md); maintainer tasks are in
[`docs/maintainers.md`](docs/maintainers.md).

## Contents

- [Report a problem](#report-a-problem)
- [Report a numeric discrepancy](#report-a-numeric-discrepancy)
- [Report an install problem](#report-an-install-problem)
- [Propose a package or method](#propose-a-package-or-method)
- [Name the source of a method change](#name-the-source-of-a-method-change)
- [Set up for development](#set-up-for-development)
- [Run the checks](#run-the-checks)
- [Follow the editing rules](#follow-the-editing-rules)
- [Open a pull request](#open-a-pull-request)
- [License](#license)

## Report a problem

Open an issue with one of the
[issue forms](https://github.com/zhangxiany-tamu/DID/issues/new/choose):

| Form | Use it when |
|---|---|
| Numeric discrepancy | An estimate, standard error, interval or bound differs from calling the R package directly. |
| Install problem | The plugin, `install.sh` or a manual setup fails, or the `did_*` tools do not appear. |
| Bug report | Anything else does not work as documented. |

A blank issue is fine for a question or a proposal.

Never paste confidential, restricted or personal data into an issue, not even a few rows or
a screenshot. Reproduce the problem on a package's built-in dataset, such as `did::mpdta`,
or on a short simulation.

## Report a numeric discrepancy

A number that differs from the package is the most serious problem this toolkit can have.
Before you report one, make sure both calls use the same options. These defaults are the
usual cause of a difference:

- Callaway–Sant'Anna event studies use `base_period = "universal"`; `did::att_gt` defaults
  to `"varying"`.
- `did_honest_sensitivity` bounds the overall ATT and keeps at most five pre-periods and
  five post-periods; HonestDiD itself bounds the first post-period effect.
- Standard errors cluster on `cluster_var`. The skill and the workflow set it to the level
  where treatment was assigned, such as the state.
- Always-treated units are dropped before estimation, and bootstrap results depend on the
  seed. The tools report both in their metadata.

The form asks for what you ran, the result, the direct package call and its result, the
versions, the data, and the replay folder if there is one. `did_ping` returns the R and
package versions; in plain R, use `sessionInfo()`. If the run used `did-mcp`,
`did_export_replay` writes a folder whose `analysis.R` reruns it with R alone. Attach it
without its `data/` folder unless the data are public.

## Report an install problem

Run the setup check from the repository root and paste its output into the install problem
form:

```bash
./install.sh --check
```

It checks Node.js, Rscript, the required R packages, the `did-mcp` build, the skill and
workflow links and the server registration, prints a fix for each missing item, and writes
nothing. For a plugin install without a clone, ask Claude to run `did_ping` and paste its
`setup` field instead. The form also asks for your operating system, the R, Node.js and
Claude Code versions, and how you installed: the plugin, `install.sh` or by hand.

## Propose a package or method

Open a blank issue before you write code. The [backlog](skill/BACKLOG.md) is
evidence-driven: a package or method is added or promoted when real analyses need it or
keep failing without it, not because it is new. Describe:

- the design it serves, and where the current methods fall short;
- the R package, where it is published (CRAN or GitHub) and the version;
- a public example: the package's own dataset or a short simulation;
- the source of the method, as in the next section.

Package membership is set in one file,
[`skill/references/package-registry.json`](skill/references/package-registry.json). After
editing it, regenerate and check the generated inventories from the repository root:

```bash
node scripts/package-maintenance.mjs sync
node scripts/package-maintenance.mjs check
```

A new package also needs `<package>_quick_start.md` and `<package>-additional.md` in
`skill/references/packages/`, with examples that run against the installed package on
built-in data or a short simulation, and updates to the relevant step guide,
`skill/METHOD_MATRIX.md` and `skill/SKILL.md`. If the workflow should check it, add it to
`PACKAGES` in `workflow/did-pipeline.js`. Do not copy upstream manuals; `check` rejects
them. [`skill/PACKAGE_MAINTENANCE.md`](skill/PACKAGE_MAINTENANCE.md) describes the registry
fields and how to review a package change.

## Name the source of a method change

A change to how an estimate, standard error, test, bound or diagnostic is computed or
interpreted must name its source in the pull request:

- package documentation: the package, its version and the help topic or vignette, for
  example the `base_period` argument of `did::att_gt` in `did` 2.5.1; or
- a paper: the authors, the year, and the section, equation or proposition.

Show the effect with a comparison against the package called directly: a contract in
`mcp/scripts/test-estimator-contracts.R`, `mcp/scripts/test-inference-contracts.R` or
`mcp/scripts/test-robustness-contracts.R`, or a before-and-after on a built-in dataset. An
R recipe in a step guide that `mcp/scripts/test-guide-recipes.R` runs must keep passing it. Add the change to [`CHANGELOG.md`](CHANGELOG.md),
and say in [`MIGRATION.md`](MIGRATION.md) what users must re-run.

## Set up for development

You need R 4.x, Node.js 22 or newer and Git, and Claude Code to try the skill, the workflow
and the plugin.

```bash
git clone https://github.com/zhangxiany-tamu/DID.git
cd DID
Rscript mcp/r/install_packages.R --required-only   # drop the flag to add optional ones
cd mcp && npm ci && npm run build
```

To try your working copy in Claude Code, run `./install.sh` from the repository root. It
links `skill/` and the workflow into `~/.claude`; with `--yes` it also registers the server
built in `mcp/dist/`. `./install.sh --help` lists the options. Do not install the plugin as
well: two installs give two copies of every tool.

## Run the checks

Run these from `mcp/` before every pull request:

```bash
npm ci                     # the locked dependencies
npm run build              # TypeScript build
npm test                   # unit tests; also checks that the version numbers agree
npm run test:maintenance   # validation tooling, workflow, package-registry and doc-claim tests
npm run smoke:all          # needs R: R contracts, step guide recipes, smoke tests
```

- After any change under `mcp/src/`, run `npm run bundle` and commit
  `mcp/bundle/did-mcp.mjs`. The plugin runs that file, not `mcp/dist/`.
- `npm run smoke:all` needs R and the required packages. If you cannot run it, say so in
  the pull request; it matters most when R code, an estimator or a tool changes.
- After a change to `.claude-plugin/`, run `claude plugin validate --strict .` from the
  repository root.
- Continuous integration ([`checks.yml`](.github/workflows/checks.yml)) has two parts.
  - On Node 22 and 24 it runs the build, the unit tests, the maintenance and workflow tests
    and the package inventory check. Its R has only jsonlite, so the replay integration test
    skips there and names the packages it lacks.
  - A Linux job with the current CRAN releases runs the R contracts and that replay test.
    `DID_MCP_REQUIRE_R_PACKAGES=1` makes a missing package fail the test instead of skipping it.
  - The smoke tests run only locally.
- You do not need to run the real-data audits (`npm run validate:real`): they need six
  datasets that are not in the repository. See
  [`mcp/REAL_DATA_VALIDATION.md`](mcp/REAL_DATA_VALIDATION.md).

## Follow the editing rules

The full list is in [`AGENTS.md`](AGENTS.md#editing-rules). In short:

- **Versions in step.** `mcp/package.json`, the `version` in the metadata of
  `skill/SKILL.md`, `.claude-plugin/plugin.json` and `CITATION.cff` carry the same version.
  A release changes all four; `npm test` fails when they differ.
- **Bundle rebuilt.** A change under `mcp/src/` ships with a rebuilt
  `mcp/bundle/did-mcp.mjs` (`npm run bundle`).
- **Workflow in sync.** When a step guide, an estimator, the never-treated coding, a tool
  contract or a tracked package changes, update `workflow/did-pipeline.js` to match: its
  `STEP_GUIDE` paths, the estimator conventions, the Step 4 and 5 definitions and
  `PACKAGES`. Keep it plain JavaScript, with no `Date.now()`, `Math.random()` or file
  access in the script body.
- **Tool names in sync.** When a tool is added, renamed or removed in
  `mcp/src/tools/index.ts`, update `skill/SKILL.md`, `skill/METHOD_MATRIX.md`,
  `mcp/README.md` and the tool list in `README.md`.
- **Contents sections.** A Markdown file over 100 lines needs a `## Contents` section with
  links to its headings.
- **A self-contained skill.** Every path that `skill/SKILL.md` refers to must exist under
  `skill/`, because `install.sh` links only that folder. Keep `SKILL.md` a router and put
  workflow detail in the step guides.
- **Public data.** Docs and tests use built-in package datasets or standard package
  examples.

## Open a pull request

- Branch from `main`, keep one topic per pull request, and link the issue it addresses.
- Write commit messages as `<type>: <description>`, with a type such as `feat`, `fix`,
  `docs`, `test`, `refactor` or `chore`.
- Fill in the [pull request template](.github/PULL_REQUEST_TEMPLATE.md).
- Add user-visible changes to the top section of [`CHANGELOG.md`](CHANGELOG.md).

## License

Contributions are released under the repository's [MIT License](LICENSE).
