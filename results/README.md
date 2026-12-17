# Results

Summaries that are safe to commit. The shot-level data they come from is not: it lives under
`data/` (gitignored) and is shared with collaborators privately.

## `a3z_fit_<season>/` and `a3z_fit_<season>_no_constant/`

The commentary feature weights, fit on All Three Zones shot tracking matched to MoneyPuck.

- `weights.csv`: one row per feature. The fitted weight (log-odds added to MoneyPuck's xG), its
  95% range, the app weight recorded when this fit was made, how many training shots had the
  feature, and whether the feature was used by the app at that time. The app has since adopted
  more fitted weights; see `annotate/src/coefficients.ts` for the current values.
- `evaluation.csv`: scores on the held-out test games only (20% of games, seed 2024). Log loss
  and Brier score, lower is better, for MoneyPuck alone, MoneyPuck plus an overall correction, and
  MoneyPuck plus the fitted weights, over all shots and per feature.
- `model.json`: reusable fitted model. The committed no-constant fit includes this file;
  `predict()` can load it and add predictions to a new shot table with the required columns.
  Running either fit command also writes a model file for that fit.

`_no_constant` uses the app's formula shape (MoneyPuck + feature weights), but its evaluation uses
the raw fitted value for every feature. It is not the app's exact configuration: the app holds
three effects at zero. Two were held based on training-only p-values; the tip feature was held
because the shot match can be unreliable. The version without the suffix also fits one shared
correction, which is not part of the app's formula.

Rebuild (see the main README for the full pipeline):

    xg-a3z-fit
    xg-a3z-fit --no-constant

The committed CSVs predate the app's current coefficient choices, so their `used_in_app` and
app-weight columns describe the earlier version. Re-running the fit updates them from the current
code and writes a new `model.json`.

**Data credit:** shot tracking by [All Three Zones](https://www.allthreezones.com/) (Corey
Sznajder), shared with us privately and not redistributable. See the [A3Z Patreon
page](https://www.patreon.com/CSznajder) for current raw-data access information. Shot xG from
[MoneyPuck](https://moneypuck.com/data.htm).
