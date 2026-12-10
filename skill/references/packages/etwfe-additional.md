# etwfe: Additional Practical Notes

Curated notes for `etwfe`, checked against the installed help and local runs of
`etwfe` 0.6.0 (2026-12-09). CRAN has 0.6.2, not yet validated here.

## Repository Coverage

- **Repo**: [grantmcdermott/etwfe](https://github.com/grantmcdermott/etwfe)
- The package is intentionally narrow: `etwfe()` for estimation (passed to
  `fixest::feols()` or `feglm()`), `emfx()` for effects via `marginaleffects`,
  and a `plot()` method for `emfx` results.

## Verified Behavior

- `cgroup = "notyet"` (the default) returns event times 0 and later only;
  `cgroup = "never"` adds leads, with `e = -1` as the reference (estimate 0).
- On `mpdta` with `lpop`, the overall ATT is -0.0420 with `cgroup = "never"`
  (`did::att_gt(xformla = ~lpop)` with never-treated controls gives -0.0418)
  and -0.0506 with `"notyet"`.
- Never-treated units may be coded 0 or `Inf` (identical estimates); `NA`
  errors with "missing value where TRUE/FALSE needed".
- Extra arguments such as `vcov = ~id` pass through to `fixest`.

## Practical Patterns

- Keep estimation and effect extraction as separate steps (`etwfe`, then `emfx`).
- Use `cgroup = "never"` whenever leads feed a pre-trend check or HonestDiD.

## Consistency Checks

- Use only absorbing treatments; `etwfe` is not a reversible-treatment method.
- State the comparison group with every estimate; it changes both the estimand
  weights and whether leads exist.
