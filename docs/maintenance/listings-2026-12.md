# Listing drafts (December 2026)

Drafts for the distribution steps in the
[adoption review](adoption-review-2026-12-09.md#distribution). Nothing here has been
published, submitted or changed on GitHub: each step is the owner's to take, in the order
below.

## Contents

- [GitHub metadata](#github-metadata)
- [Release v2.2.0](#release-v220)
- [MCP Registry](#mcp-registry)
- [Directories and lists](#directories-and-lists)

## GitHub metadata

On 2026-12-09 the repository's description was "Modern Difference-in-Differences,
agent-driven.", with no homepage and the topics `agentic-ai`, `causal-inference` and
`difference-in-difference`. The usual topic is `difference-in-differences` (449
repositories use it; `difference-in-difference` has 12).

Description:

> Modern Difference-in-Differences in R for Claude Code and other MCP clients: design
> profile, TWFE diagnostics, robust estimators, pre-trend power, HonestDiD sensitivity,
> and an agent-free R replay.

Commands for the owner (not run):

```bash
gh repo edit zhangxiany-tamu/DID \
  --description "Modern Difference-in-Differences in R for Claude Code and other MCP clients: design profile, TWFE diagnostics, robust estimators, pre-trend power, HonestDiD sensitivity, and an agent-free R replay." \
  --homepage "https://github.com/zhangxiany-tamu/DID/tree/main/docs/examples/mpdta" \
  --add-topic difference-in-differences --add-topic event-study --add-topic econometrics \
  --add-topic rstats --add-topic mcp-server --add-topic claude-code --add-topic claude-code-plugin \
  --add-topic claude-skills --remove-topic difference-in-difference
```

## Release v2.2.0

The repository has tags `skill-v1.1.0-flat` and `v2.0.0` only; 2.1.0 and 2.1.1 were
merged without tags. Tag `v2.2.0` on `main` after the release is merged.

Title: `v2.2.0: clustering at the assignment level, matched estimands, agent-free replay`

Notes:

> **What changed for analyses**
>
> - HonestDiD now analyzes the overall ATT by default, the number the estimators report,
>   instead of the equal-weight average of post-period effects. Pass
>   `target: "post_average"` to reproduce 2.1 results. It notes when its fixed-weight
>   standard error is much smaller than the estimator's own, which makes the breakdown
>   value optimistic.
> - The design profile finds the level at which treatment was assigned (a state, say).
>   The skill and the workflow cluster there and report how many clusters are treated,
>   overall and at each event time, with a caution when fewer than 10 are.
> - The power analysis reports the bias a just-undetectable linear pre-trend would cause
>   in the overall ATT, in outcome units and as a share of the estimate.
> - The report states each estimate's estimand, comparison group and clusters, describes
>   TWFE diagnostics as the comparisons the regression makes, and phrases the verdict as
>   conditions.
>
> **New**
>
> - `did_export_replay` writes the analysis as a folder whose `analysis.R` reruns it with R
>   alone and checks every number.
> - `./install.sh --check` and `did_ping`'s `setup` report missing prerequisites with the
>   command that fixes each.
> - The [mpdta example](https://github.com/zhangxiany-tamu/DID/tree/main/docs/examples/mpdta)
>   is regenerated with state clustering, and ships its replay folder.
>
> Upgrade notes: [MIGRATION.md](https://github.com/zhangxiany-tamu/DID/blob/main/MIGRATION.md#upgrading-to-220).

## MCP Registry

The [official MCP Registry](https://registry.modelcontextprotocol.io) lists servers whose
package is published elsewhere, here npm. On 2026-12-09 the npm names `did-mcp` and
`@zhangxiany-tamu/did-mcp` were both unclaimed.

Before publishing, the npm package needs work:

1. **Ship the R side.** The server runs `mcp/r/bridge.R` and the R files beside it, and
   `mcp/r/package_provenance.R` and `mcp/r/install_packages.R` read
   `skill/references/package-registry.json` and `skill/scripts/package-status.R`, which
   sit outside `mcp/`. The package must include `bundle/`, `r/` and a copy of those two
   skill files, and the R code must find the copy.
2. **Declare the registry name.** Add `"mcpName": "io.github.zhangxiany-tamu/did-mcp"` to
   `mcp/package.json`; the registry checks it against the published package.
3. **Test the tarball.** `npm pack`, install the tarball in an empty folder, run
   `npx did-mcp` from an MCP client, and call `did_ping`.

A `server.json` draft. The field names follow the registry schema as of late 2025; run
`mcp-publisher init` and compare before publishing:

```json
{
  "name": "io.github.zhangxiany-tamu/did-mcp",
  "description": "Modern Difference-in-Differences in R: design profile, TWFE diagnostics, robust estimators, pre-trend power, HonestDiD sensitivity, reports and an agent-free replay.",
  "repository": { "url": "https://github.com/zhangxiany-tamu/DID", "source": "github" },
  "version": "2.2.0",
  "packages": [
    {
      "registryType": "npm",
      "identifier": "did-mcp",
      "version": "2.2.0",
      "transport": { "type": "stdio" },
      "environmentVariables": [
        {
          "name": "R_PATH",
          "description": "Rscript to run (default: Rscript on PATH). Needs R 4.x with the packages from install_packages.R.",
          "isRequired": false
        }
      ]
    }
  ]
}
```

Publishing (owner): `npm publish` from the prepared package, then `mcp-publisher login
github` and `mcp-publisher publish`. Glama and other directories pull from the registry.

## Directories and lists

One line per channel, to adapt to each list's format. Check each list's contribution
rules first; several want a demo or a minimum age.

| Channel | Draft entry |
|---|---|
| [awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers) (after the registry) | `[zhangxiany-tamu/DID](https://github.com/zhangxiany-tamu/DID)` — Difference-in-Differences in R: robust staggered-adoption estimators, pre-trend power, HonestDiD sensitivity, reports and an agent-free R replay. |
| [awesome-claude-code](https://github.com/hesreallyhim/awesome-claude-code) (issue form) | did-analysis: a skill, MCP server and reviewed workflow for modern Difference-in-Differences in R, with a worked example and R replay. |
| [awesome-claude-skills](https://github.com/ComposioHQ/awesome-claude-skills) | did-analysis — modern Difference-in-Differences in R (Callaway–Sant'Anna, Sun–Abraham, imputation, HonestDiD). |
| [awesome-ai-for-economists](https://github.com/hanlulong/awesome-ai-for-economists) | An agent toolkit that runs a modern DiD analysis in R and exports an R script a coauthor can rerun without AI. |
| [awesome-causal-inference](https://github.com/matteocourthoud/awesome-causal-inference) | Agent toolkit for Difference-in-Differences in R built on did, fixest, didimputation, did2s, staggered, pretrends and HonestDiD. |
| Anthropic plugin directory (claude.ai/directory/manage) | Name: DiD Analysis. Category: data analysis. Summary: the plugin description in `.claude-plugin/plugin.json`. |

Lead every pitch with the [mpdta example](../examples/mpdta/) and its replay folder: a
reader sees the output and can rerun it without installing anything but R.
