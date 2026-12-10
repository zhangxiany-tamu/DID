## Summary

<!-- What changes for a user, and why. For a method change, name the source: the package
documentation (package, version, help topic) or a paper (authors, year, section). -->

## Checklist

- [ ] Linked issue: <!-- "Closes #123", or why there is none -->
- [ ] Ran from `mcp/`: `npm run build`, `npm test` and `npm run test:maintenance`
- [ ] Ran `npm run smoke:all` with R, if R code, an estimator or a tool changed
- [ ] Ran `npm run bundle` and committed `mcp/bundle/did-mcp.mjs`, if `mcp/src/` changed
- [ ] Updated the docs the change touches: step guides, `skill/SKILL.md`,
  `skill/METHOD_MATRIX.md`, `mcp/README.md`, `workflow/did-pipeline.js`
- [ ] Added the change to `CHANGELOG.md`, and to `MIGRATION.md` if users must act
- [ ] For a release: set the same new version in `mcp/package.json`, `skill/SKILL.md`,
  `.claude-plugin/plugin.json` and `CITATION.cff`
- [ ] Ran `claude plugin validate --strict .`, if `.claude-plugin/` changed
- [ ] Added no confidential or restricted data to code, tests, fixtures or examples
