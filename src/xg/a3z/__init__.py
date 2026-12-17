"""Fitting the commentary feature weights on All Three Zones (A3Z) shot data.

Run in order; each step writes a CSV the next one reads:

    load_shots        A3Z game sheets  -> data/a3z/<year>/a3z_shots.csv
    match_moneypuck   pair each shot with MoneyPuck -> a3z_matched.csv
    fit_weights       the fitted weights -> results/a3z_fit_<year>*/

crosscheck (separate) compares our model's tags with A3Z's on the games both cover
                  -> data/out/a3z/ (git-ignored)

This is calibration, separate from the weekly pipeline. A3Z game sheets are
licensed data and are never committed; see the README.
"""
