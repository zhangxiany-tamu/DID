# Specifications estimated in this session

The session's estimation tools ran 18 specification(s), 16 with an estimate, listed in
the order they ran. A report presents one of them as the main result; this log shows the others.
A call that returned an error was not recorded and is not listed; an estimator that a comparison
or a robustness grid could not run is listed with its reason. Call numbers match calls.json.

| Call | Tool | Estimator | Specification | ATT | SE | 95% CI | Units | Status |
|---:|---|---|---|---:|---:|---|---:|---|
| 6 | did_compare_estimators | cs | outcome_var=lemp; cluster_var=state; base_period=universal; seed=20231; panel_id=panel_1 | -0.03976 | 0.01708 | [-0.07325, -0.006279] | 500 | ok |
| 6 | did_compare_estimators | sa | outcome_var=lemp; cluster_var=state; base_period=universal; seed=20231; panel_id=panel_1 | -0.03995 | 0.01025 | [-0.06003, -0.01987] | 500 | ok |
| 6 | did_compare_estimators | bjs | outcome_var=lemp; cluster_var=state; base_period=universal; seed=20231; panel_id=panel_1 | -0.04771 | 0.01866 | [-0.08429, -0.01113] | 500 | ok |
| 6 | did_compare_estimators | did2s | outcome_var=lemp; cluster_var=state; base_period=universal; seed=20231; panel_id=panel_1 | -0.04771 | 0.02171 | [-0.09026, -0.005158] | 500 | ok |
| 6 | did_compare_estimators | staggered | outcome_var=lemp; cluster_var=state; base_period=universal; seed=20231; panel_id=panel_1 | -0.04705 | 0.01161 | [-0.06982, -0.02429] | 500 | ok |
| 7 | did_robustness | cs | base: outcome_var=lemp; cluster_var=state; base_period=universal; seed=20231; panel_id=panel_1 | -0.03976 | 0.01708 | [-0.07325, -0.006279] | 500 | ok |
| 7 | did_robustness | sa | estimator = sa | -0.03995 | 0.01025 | [-0.06003, -0.01987] | 500 | ok |
| 7 | did_robustness | bjs | estimator = bjs | -0.04771 | 0.01866 | [-0.08429, -0.01113] | 500 | ok |
| 7 | did_robustness | did2s | estimator = did2s | -0.04771 | 0.02171 | [-0.09026, -0.005158] | 500 | ok |
| 7 | did_robustness | staggered | estimator = staggered | -0.04705 | 0.01161 | [-0.06982, -0.02429] | 500 | ok |
| 7 | did_robustness | cs | control_group = nevertreated (base: notyettreated) | -0.03995 | 0.01574 | [-0.0708, -0.009107] | 500 | ok |
| 7 | did_robustness | cs | anticipation = 1 (base: 0) | -0.04521 | 0.03057 | [-0.1051, 0.01472] | 480 | ok |
| 7 | did_robustness | cs | no covariates |  |  |  |  | skipped: The base specification has no covariates; pass xformla_vars to compare estimates with and without them. |
| 7 | did_robustness | cs | est_method |  |  |  |  | skipped: Applies to cs with covariates; without covariates dr, ipw and reg give the same estimate. |
| 7 | did_robustness | cs | cluster_var = countyreal (base: state) | -0.03976 | 0.01245 | [-0.06417, -0.01536] | 500 | ok |
| 7 | did_robustness | cs | without cohort 2004 (20 units) | -0.02311 | 0.01242 | [-0.04745, 0.001239] | 480 | ok |
| 7 | did_robustness | cs | without cohort 2006 (40 units) | -0.04796 | 0.02006 | [-0.08729, -0.008642] | 460 | ok |
| 7 | did_robustness | cs | without cohort 2007 (131 units) | -0.05148 | 0.02432 | [-0.09915, -0.003803] | 369 | ok |
