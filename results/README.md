# Results

Summaries that are safe to commit. The shot-level data they come from is not: it lives under
`data/` (gitignored) and is shared with collaborators privately.

## `a3z_fit_<season>/` and `a3z_fit_<season>_no_constant/`

The commentary feature weights, fit on All Three Zones shot tracking matched to MoneyPuck.

- `weights.csv`: one row per feature. The fitted weight (log-odds added to MoneyPuck's xG), its
  95% range, the current hand-set weight from `annotate/src/coefficients.ts`, how many training
  shots had the feature, and whether the app uses it (`odd_man_rush` is fit only).
- `evaluation.csv`: scores on the held-out test games only (20% of games, seed 2024). Log loss
  and Brier score, lower is better, for MoneyPuck alone, MoneyPuck plus an overall correction, and
  MoneyPuck plus the fitted weights, over all shots and per feature.

`_no_constant` is the app's exact formula (MoneyPuck + weights), so those are the weights to plug
into `coefficients.ts`. The version without the suffix also fits one shared constant and scores
better, but its weights are measured against a shot with no features, not against MoneyPuck.

Rebuild (see the main README for the full pipeline):

    python scripts/a3z_fit_weights.py
    python scripts/a3z_fit_weights.py --no-constant

**Data credit:** shot tracking by All Three Zones (Corey Sznajder), shared with us privately.
Shot xG from MoneyPuck.com.
