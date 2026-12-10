# did2s: Additional Practical Notes (Repo-Derived)

This addendum captures repository details not covered in the quick start.

## Repository Coverage

- **Repo**: [kylebutts/did2s](https://github.com/kylebutts/did2s)
- Package/version: `did2s 1.2.0` (CRAN). It imports `staggered`, which CRAN will archive unless its check issues are fixed by 2027-01-09 (see `staggered_quick_start.md`).
- Implementation assets: `R` (9 files), `man` (9), `vignettes` (2), `tests` (4)

## Repo-Only Insights

- `did3s()` exists only in the GitHub development version (1.3.0); CRAN did2s 1.2.0 does not export it.
- `get_honestdid_obj_did2s()` and `honest_did_did2s()` pass did2s event studies to HonestDiD. Their pre-period coefficients are not comparable placebo estimates (see the quick start), so run HonestDiD on a CS or SA event study instead.
- `robust_solve_XtX` indicates numerical-stability handling is part of the estimator pipeline.

## Useful Files (on GitHub)

- `R/did2s.R` — Core two-stage estimator
- `R/did3s.R` — Three-stage variant (development version only)
- `R/honest_did.R` — HonestDiD integration
- `vignettes/event_study.Rmd` — Event study workflow

## Practical Upgrade Pattern

- Use did2s for the overall ATT and the post-period effects; run pre-trend power and HonestDiD on a CS or SA event study.
- Keep an eye on solver behavior in near-singular first-stage designs.

## Consistency Checks

- Ensure `cluster_var` matches assignment structure.
- For event studies, treat `Inf` coding for never-treated consistently across model setup and plotting.
