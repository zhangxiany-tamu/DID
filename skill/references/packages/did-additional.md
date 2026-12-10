# did: Additional Practical Notes (Repo-Derived)

This addendum focuses on repository-level details not covered in the quick start.

## Repository Coverage

- **Repo**: [bcallaway11/did](https://github.com/bcallaway11/did)
- Package/version: `did 2.3.0`
- Implementation assets: `R` (24 files), `man` (42), `vignettes` (5), `tests` (16)

## Repo-Only Insights

- The repo has an `R/honest_did/` bridge (`honest_did.AGGTEobj`) that did 2.3.0 does not ship; HonestDiD 0.2.6 has the same method internally (`HonestDiD:::honest_did`), which requires `base_period = "universal"`.
- `conditional_did_pretest()` exists but fails on its own documented example in did 2.3.0 and is not maintained; use the Step 3 covariate checks instead.
- Test suite is broad: point estimates, inference, pretest behavior, simulation consistency, and user bug regressions.

## Useful Files (on GitHub)

- `R/att_gt.R` — Core group-time ATT estimation
- `R/aggte.R` — Aggregation engine
- `R/honest_did/honest_did.R` — HonestDiD bridge (GitHub only; not in did 2.3.0)
- `vignettes/TWFE.Rmd` — TWFE comparison vignette

## Practical Upgrade Pattern

- For production runs, follow `att_gt`/`aggte` with the Step 4 power analysis and Step 5 HonestDiD sensitivity (universal base period, influence-function covariance) instead of stopping at event-study plots.
- When results are policy-facing, inspect `test-user_bug_fixes.R` patterns to avoid known edge-case mistakes.

## Consistency Checks

- Keep `control_group` and `base_period` explicit and reported.
- Align clustering with treatment-assignment level before inference.
- Before HonestDiD, drop the reference period (`e = -1` with a universal base) from both coefficients and covariance.
