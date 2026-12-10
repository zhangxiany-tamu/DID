# panelView: Additional Practical Notes (Repo-Derived)

This addendum provides repository-level context not covered in the quick start.

## Repository Coverage

- **Repo**: [xuyiqing/panelView](https://github.com/xuyiqing/panelView)
- **Documentation site**: [yiqingxu.org/packages/panelView/](https://yiqingxu.org/packages/panelView/)
- Package/version: `panelView 1.1.18` installed; the GitHub version is 1.3.1
- Implementation assets: `R` (1 core file), `man`, `vignettes`

## Repo-Only Insights

- The package is a single-function package: `panelview()` handles all three plot types via the `type` argument.
- `panelview()` draws the plot itself, also inside functions and loops, and returns the ggplot object invisibly. Do not wrap it in `print()`: that draws the plot a second time.
- With ggplot2 4.x, version 1.1.18 emits many ggplot2 deprecation warnings (`size`, `margin()`); they do not affect the plot.
- The function name is lowercase (`panelview`) even though the package is uppercase (`panelView`).

## Practical Tips

- **Large panels**: With more than 300 units, panelview turns the grid lines off; heatmaps of many hundreds of units are hard to read. `collapse.history = TRUE` collapses units with the same treatment history, or plot a sample of units.
- **`by.timing = TRUE`**: Use this for staggered designs: it sorts units by adoption time, so the rollout is visible at a glance.
- **Save plots**: assign the returned object and save it with ggplot2:
  ```r
  p <- panelview(y ~ D, data = df, index = c("id", "year"),
                 type = "treat", by.timing = TRUE)
  ggplot2::ggsave("rollout.png", p, width = 9, height = 7, dpi = 150)
  ```
- **Multi-valued treatment**: The function supports non-binary treatment variables. Use custom `color` vectors to distinguish levels.

## Consistency Checks

- Ensure the treatment indicator matches the timing variable (a common error is having `D = 1` for periods before `first.treat`, or using an ever-treated flag).
- Verify `index` order: first element is the unit identifier, second is the time variable.
- For `type = "outcome"`, the LHS of the formula must be a numeric outcome variable.
