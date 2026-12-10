# gsynth: Additional Practical Notes

Curated notes for `gsynth`, checked against the installed help, source, and
local runs of `gsynth` 1.3.1 with `fect` 2.1.0 (2026-12-09). CRAN has 1.4.0.

## Status

- **Repo**: [xuyiqing/gsynth](https://github.com/xuyiqing/gsynth)
- Since 1.3.0 (per its startup message), `gsynth()` calls
  `fect::fect(method = "gsynth")`, then sets the class to `"gsynth"`.
  `EM = TRUE` maps to `method = "ife"` and `estimator = "mc"` to `method = "mc"`.
  CRAN 1.4.0 imports `fect` 2.0.0 or later.
- It refuses reversible treatment ("Gsynth can't be used when treatments have
  reversals."). Use `fect` for treatments that switch off.

## Defaults (from the installed formals)

| Argument | Default | Note |
|---|---|---|
| `force` | `"unit"` | Not `"two-way"`; set it explicitly. |
| `r` | `0` | With `CV = TRUE`, cross-validation searches from `r` up to 5. |
| `CV` | `TRUE` | `k = 5` folds apply to matrix completion. |
| `estimator` | `"ife"` | `"mc"` selects matrix completion. |
| `se` | `FALSE` | No uncertainty estimates unless requested. |
| `inference` | `NULL` | Parametric for IFE without EM; bootstrap for EM or `"mc"`. |
| `nboots` | `200` | |
| `parallel` | `TRUE` | Set `FALSE` for small jobs or restricted sessions. |
| `min.T0` | `5` | Minimum pre-treatment periods per treated unit. |

## Practical Patterns

- Set `seed` and record `force`, `r.cv`, `inference`, and `nboots` with each result.
- Check fit and factor rank choices before policy conclusions.

## Consistency Checks

- Confirm that no unit switches treatment off before calling `gsynth()`.
- Results match `fect(method = "gsynth")` with the same arguments (verified on
  `simdata`: identical ATT); prefer `fect` for new work so that placebo and
  carryover tests are available.
