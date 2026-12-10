"""Fit the commentary feature weights on All Three Zones (A3Z) shots.

    python scripts/a3z_fit_weights.py [--season 2024] [--no-constant] [--test-frac 0.2] [--seed 2024]
    python scripts/a3z_fit_weights.py <a3z_matched.csv> <out_dir> [...]

With no paths it reads data/a3z/<season>/a3z_matched.csv and writes results/a3z_fit_<season>/
(or results/a3z_fit_<season>_no_constant/ with --no-constant).

Input is the table from a3z_match_moneypuck.py: every A3Z shot paired with the same MoneyPuck
shot. A3Z logs every shot the same way, goal or not, which is what our commentary data lacks (it
describes goals far more than misses), so this is where a weight can be measured instead of set by
hand.

The model is the one the app already uses (annotate/src/coefficients.ts):

    chance of a goal = sigmoid( logit(MoneyPuck xG) + sum of weight * feature )

MoneyPuck's xG goes in as a fixed starting point (an "offset"), so each weight is only what that
feature adds beyond MoneyPuck. Logistic regression picks the weights that make those chances best
match which shots actually went in. All features are fit together, so when two happen on the same
play (a rush with a cross-ice pass) they share the credit rather than both claiming it.

Validation: games, not shots, are split into a training set and a held-out test set. Weights are
fit on training games only, and every quality number printed comes from the test games.

Steps, each a function so they can be reused or swapped:
    condition()  matched CSV -> one row per usable shot, with 0/1 feature columns
    split()      -> training games / test games
    train()      -> fitted model
    predict()    -> adds a probability column to any shot table
    evaluate()   -> MoneyPuck vs. adjusted, on the test games

Writes to <out_dir>: weights.csv (fitted weight, 95% range, hand-set weight) and
evaluation.csv (test-set scores). These are summaries, safe to commit. The shot-level A3Z data
they come from is private and stays under data/ (gitignored).
"""
import argparse
import os
import re
import sys

import numpy as np
import pandas as pd
import statsmodels.api as sm

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import A3Z, RESULTS, ROOT  # noqa: E402

COEFFICIENTS_TS = os.path.join(ROOT, "annotate", "src", "coefficients.ts")

# Our commentary feature -> how A3Z records the same thing. Agreed mapping; see TRANSFER.md.
FEATURES = {
    "screen_opponent": lambda d: d.screen == 1,
    "cross_ice_pass": lambda d: d.a1_zone.str.contains("rr"),       # pass crossed the middle
    "behind_net_feed": lambda d: d.a1_zone.str.contains("oel"),     # pass from behind the net
    "one_timer": lambda d: d.shot_type == "o",
    "slot_feed": lambda d: d.sc == 1,                               # A3Z "SC?" scoring-chance pass
    "breakaway": lambda d: d.oddman == "1 on 0",
    "deflect_off_teammate": lambda d: d.shot_type == "t",           # tip
    "second_chance_scramble": lambda d: d.shot_type == "r",         # rebound
    # Outnumbered on the way in, excluding the clean 1-on-0 that "breakaway" already covers, so
    # the two are disjoint and their weights do not overlap. Used in the app from c3 onwards: it
    # was held back while "whether it came off the rush" sat in ALREADY_IN_MODEL, but MoneyPuck's
    # shotRush column is empty in practice (2 of 11193 shots), so this is not double-counting.
    "odd_man_rush": lambda d: (d.oddman != "") & (d.oddman != "1 on 0"),
}
# Fitted but deliberately not copied into coefficients.ts. Empty: every feature above is in use.
# Anything added here still belongs in FEATURES, so its effect cannot leak into the other weights.
FIT_ONLY: set[str] = set()

# Same clamp as logit() in coefficients.ts.
P_LO, P_HI = 1e-4, 1 - 1e-4


def logit(p):
    p = np.clip(p, P_LO, P_HI)
    return np.log(p / (1 - p))


def condition(matched_csv: str) -> pd.DataFrame:
    """One row per shot we can learn from: matched to MoneyPuck, not into an empty net."""
    d = pd.read_csv(matched_csv, dtype={"shooter": str}, keep_default_na=False, na_values=[""])
    d = d[d.mp_shot_id.notna()].copy()
    d = d[d.mp_empty_net.astype(float) == 0]
    for col in ("a1_zone", "shot_type", "oddman"):
        d[col] = d[col].fillna("").astype(str).str.strip().str.lower()
    out = pd.DataFrame({
        "game_id": d.game_id.astype(int),
        "goal": d.mp_goal.astype(int),
        "xg_moneypuck": d.mp_xg.astype(float),
    }, index=d.index)
    for name, rule in FEATURES.items():
        out[name] = rule(d).astype(int)
    return out.reset_index(drop=True)


def split(shots: pd.DataFrame, test_frac: float, seed: int):
    """Whole games go to one side or the other, so no game is in both."""
    games = np.sort(shots.game_id.unique())
    rng = np.random.default_rng(seed)
    test = set(rng.choice(games, size=round(len(games) * test_frac), replace=False))
    is_test = shots.game_id.isin(test)
    return shots[~is_test], shots[is_test]


def design(shots: pd.DataFrame, features, constant: bool = True) -> pd.DataFrame:
    # With constant=True, one extra weight shared by every shot absorbs any overall gap between
    # these shots and MoneyPuck, and each feature weight is measured against a shot with no
    # features. With constant=False the formula is exactly the app's (MoneyPuck + weights), so the
    # weights can be plugged into coefficients.ts as they are.
    x = shots[list(features)]
    return sm.add_constant(x, has_constant="add") if constant else x


def train(shots: pd.DataFrame, features=tuple(FEATURES), constant: bool = True):
    model = sm.GLM(shots.goal, design(shots, features, constant), family=sm.families.Binomial(),
                   offset=logit(shots.xg_moneypuck))
    fit = model.fit()
    fit.features_ = list(features)
    fit.constant_ = constant
    return fit


def predict(fit, shots: pd.DataFrame, col: str = "xg_adjusted") -> pd.DataFrame:
    out = shots.copy()
    out[col] = fit.predict(design(shots, fit.features_, fit.constant_),
                           offset=logit(shots.xg_moneypuck))
    return out


def log_loss(y, p):
    p = np.clip(p, P_LO, P_HI)
    return float(-np.mean(y * np.log(p) + (1 - y) * np.log(1 - p)))


def evaluate(test: pd.DataFrame, cols) -> pd.DataFrame:
    """Lower is better for both scores. Per-feature rows: actual vs. predicted goal rate."""
    rows = []
    for c in cols:
        rows.append({"group": "all shots", "model": c, "shots": len(test),
                     "actual_goal_rate": test.goal.mean(), "predicted_goal_rate": test[c].mean(),
                     "log_loss": log_loss(test.goal, test[c]),
                     "brier": float(np.mean((test[c] - test.goal) ** 2))})
    for f in FEATURES:
        sub = test[test[f] == 1]
        for c in cols:
            rows.append({"group": f, "model": c, "shots": len(sub),
                         "actual_goal_rate": sub.goal.mean(), "predicted_goal_rate": sub[c].mean(),
                         "log_loss": log_loss(sub.goal, sub[c]),
                         "brier": float(np.mean((sub[c] - sub.goal) ** 2))})
    return pd.DataFrame(rows)


def hand_set_weights(path: str = COEFFICIENTS_TS) -> dict:
    """The current hand-set WEIGHTS table, read from the app so the two can't drift apart."""
    text = open(path).read()
    block = text[text.index("export const WEIGHTS"):]
    block = block[:block.index("};")]
    return {k: float(v) for k, v in re.findall(r"(\w+):\s*(-?[\d.]+)", block)}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("matched_csv", nargs="?", help="default: data/a3z/<season>/a3z_matched.csv")
    ap.add_argument("out_dir", nargs="?", help="default: results/a3z_fit_<season>[_no_constant]")
    ap.add_argument("--season", type=int, default=2024, help="season start year, e.g. 2024")
    ap.add_argument("--test-frac", type=float, default=0.2)
    ap.add_argument("--seed", type=int, default=2024)
    ap.add_argument("--no-constant", action="store_true",
                    help="fit without the shared constant: the app's exact formula, so these are "
                         "the weights to plug into coefficients.ts")
    a = ap.parse_args()
    a.matched_csv = a.matched_csv or str(A3Z / str(a.season) / "a3z_matched.csv")
    a.out_dir = a.out_dir or str(
        RESULTS / f"a3z_fit_{a.season}{'_no_constant' if a.no_constant else ''}")

    shots = condition(a.matched_csv)
    tr, te = split(shots, a.test_frac, a.seed)
    print(f"shots {len(shots)} in {shots.game_id.nunique()} games (empty nets dropped)")
    print(f"train {len(tr)} shots / {tr.game_id.nunique()} games, "
          f"test {len(te)} shots / {te.game_id.nunique()} games, seed {a.seed}")

    fit = train(tr, constant=not a.no_constant)
    baseline = train(tr, features=())  # constant only: MoneyPuck plus the overall gap, no features
    ci = fit.conf_int()
    hand = hand_set_weights()
    w = pd.DataFrame({
        "feature": fit.features_,
        "fitted_weight": [fit.params[f] for f in fit.features_],
        "range_low_95": [ci.loc[f, 0] for f in fit.features_],
        "range_high_95": [ci.loc[f, 1] for f in fit.features_],
        "p_value": [fit.pvalues[f] for f in fit.features_],
        "hand_set_weight": [hand.get(f) for f in fit.features_],
        "train_shots_with_feature": [int(tr[f].sum()) for f in fit.features_],
        "used_in_app": [f not in FIT_ONLY for f in fit.features_],
    })
    if fit.constant_:
        print(f"\nconstant (overall gap vs MoneyPuck, not a feature): {fit.params['const']:+.3f}")
    else:
        print("\nno constant: same formula as the app, weights can be plugged in as they are")
    print("\nweights, fit on training games (log-odds added to MoneyPuck):")
    print(w.round(3).to_string(index=False))

    te = predict(fit, te)
    te = predict(baseline, te, col="xg_moneypuck_plus_gap")
    ev = evaluate(te, ["xg_moneypuck", "xg_moneypuck_plus_gap", "xg_adjusted"])
    print("\ntest games only (lower log loss / brier = better):")
    print(ev[ev.group == "all shots"].round(4).to_string(index=False))
    print("\nper feature, test games: actual vs predicted goal rate")
    pf = ev[ev.group != "all shots"].pivot(index="group", columns="model",
                                           values="predicted_goal_rate")
    pf.insert(0, "actual", ev[ev.group != "all shots"].groupby("group").actual_goal_rate.first())
    pf.insert(0, "shots", ev[ev.group != "all shots"].groupby("group").shots.first())
    print(pf.loc[list(FEATURES)].round(3).to_string())

    os.makedirs(a.out_dir, exist_ok=True)
    w.to_csv(os.path.join(a.out_dir, "weights.csv"), index=False)
    ev.to_csv(os.path.join(a.out_dir, "evaluation.csv"), index=False)
    print(f"\nwrote {a.out_dir}/weights.csv and evaluation.csv")


if __name__ == "__main__":
    sys.exit(main())
