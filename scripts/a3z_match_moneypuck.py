"""Match each All Three Zones (A3Z) shot to the same shot in MoneyPuck, to get its xG.

    python scripts/a3z_match_moneypuck.py [--season 2024] [--tolerance 3]
    python scripts/a3z_match_moneypuck.py <a3z_shots.csv> <moneypuck_shots.csv> <out.csv>

With no paths it reads data/a3z/<season>/a3z_shots.csv and data/raw/moneypuck/shots_<season>.csv
and writes data/a3z/<season>/a3z_matched.csv (see scripts/paths.py).

Input is the table from a3z_load_shots.py. A shot matches a MoneyPuck shot when the game,
period, team and shooter number agree and the game clock is within --tolerance seconds (A3Z's
clock is typed by hand from the broadcast, so it can be a second or two off). If several
MoneyPuck shots qualify the nearest in time wins, and each MoneyPuck shot is used at most once.

MoneyPuck has no blocked shots, so an A3Z shot that was blocked has nothing to match: expected,
not an error. The check that the matching is right: on matched shots, A3Z and MoneyPuck should
almost always agree on whether it was a goal.

Output: the A3Z columns plus mp_xg, mp_goal, mp_empty_net, mp_shot_id and time_diff_s.
A3Z data stays out of the repo (see a3z_load_shots.py).
"""
import argparse
import collections
import os
import sys

import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import A3Z, MONEYPUCK  # noqa: E402

TEAM_CODES = {"NJ": "NJD", "TB": "TBL", "LA": "LAK", "SJ": "SJS"}
REG_PERIOD_S = 1200
REG_SEASON_OT_S = 300


def game_seconds(row) -> int:
    """A3Z's period + time remaining -> seconds since the start of the game (MoneyPuck's `time`)."""
    p = int(row.period)
    if p <= 3:
        return (p - 1) * REG_PERIOD_S + (REG_PERIOD_S - row.clock_remaining_s)
    # Regular-season overtime is one 5-minute period (4); playoff overtimes are 20 minutes each.
    length = REG_SEASON_OT_S if row.regular_season else REG_PERIOD_S
    return 3 * REG_PERIOD_S + (p - 4) * REG_PERIOD_S + (length - row.clock_remaining_s)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("a3z_csv", nargs="?", help="default: data/a3z/<season>/a3z_shots.csv")
    ap.add_argument("moneypuck_csv", nargs="?",
                    help="default: data/raw/moneypuck/shots_<season>.csv")
    ap.add_argument("out_csv", nargs="?", help="default: data/a3z/<season>/a3z_matched.csv")
    ap.add_argument("--season", type=int, default=2024, help="season start year, e.g. 2024")
    ap.add_argument("--tolerance", type=int, default=3, help="max clock difference, seconds")
    a = ap.parse_args()
    a.a3z_csv = a.a3z_csv or str(A3Z / str(a.season) / "a3z_shots.csv")
    a.moneypuck_csv = a.moneypuck_csv or str(MONEYPUCK / f"shots_{a.season}.csv")
    a.out_csv = a.out_csv or str(A3Z / str(a.season) / "a3z_matched.csv")

    a3z = pd.read_csv(a.a3z_csv, dtype={"game_id": int, "shooter": str})
    mp = pd.read_csv(a.moneypuck_csv, usecols=[
        "shotID", "season", "game_id", "period", "time", "teamCode", "playerNumThatDidEvent",
        "xGoal", "goal", "shotOnEmptyNet", "event"])

    a3z = a3z[pd.to_numeric(a3z.period, errors="coerce").notna()].copy()
    a3z["period"] = a3z.period.astype(int)
    a3z["regular_season"] = a3z.game_id < 30000
    a3z["game_s"] = a3z.apply(game_seconds, axis=1)
    # Shot rows write some teams with dots ("T.B", "N.J"); file names write "TB", "NJ".
    a3z["team_mp"] = a3z.team.str.upper().str.replace(".", "", regex=False).map(
        lambda t: TEAM_CODES.get(t, t))
    a3z["shooter_n"] = pd.to_numeric(a3z.shooter, errors="coerce")

    mp = mp[mp.season.isin(a3z.season.unique())]
    by_key = collections.defaultdict(list)  # (game, period, team) -> MoneyPuck rows
    for r in mp.itertuples(index=False):
        by_key[(r.game_id, r.period, r.teamCode)].append(r)

    used = set()
    matched, why = [], collections.Counter()
    for s in a3z.itertuples(index=False):
        cands = by_key.get((s.game_id, s.period, s.team_mp), [])
        near = [c for c in cands if abs(c.time - s.game_s) <= a.tolerance and c.shotID not in used]
        same = [c for c in near if c.playerNumThatDidEvent == s.shooter_n]
        if not cands:
            why["no MoneyPuck shots for that game/period/team"] += 1
            matched.append(None)
        elif not near:
            why[f"no MoneyPuck shot within {a.tolerance}s"] += 1
            matched.append(None)
        elif not same:
            why["shot nearby, but a different shooter"] += 1
            matched.append(None)
        else:
            best = min(same, key=lambda c: abs(c.time - s.game_s))
            used.add(best.shotID)
            matched.append(best)

    a3z["mp_shot_id"] = [m.shotID if m else None for m in matched]
    a3z["mp_xg"] = [m.xGoal if m else None for m in matched]
    a3z["mp_goal"] = [m.goal if m else None for m in matched]
    a3z["mp_empty_net"] = [m.shotOnEmptyNet if m else None for m in matched]
    a3z["mp_event"] = [m.event if m else None for m in matched]
    a3z["time_diff_s"] = [abs(m.time - g) if m else None for m, g in zip(matched, a3z.game_s)]

    ok = a3z[a3z.mp_shot_id.notna()]
    print(f"A3Z shots {len(a3z)}, matched {len(ok)} ({len(ok) / len(a3z):.1%})")
    goals = a3z[a3z.goal == 1]
    print(f"A3Z goals {len(goals)}, matched {goals.mp_shot_id.notna().sum()} "
          f"({goals.mp_shot_id.notna().mean():.1%})")
    print("\nunmatched, by reason:")
    for k, n in why.most_common():
        print(f"   {n:6d}  {k}")
    agree = (ok.goal == ok.mp_goal).mean()
    print(f"\ngoal agrees with MoneyPuck on matched shots: {agree:.2%}")
    print(pd.crosstab(ok.goal, ok.mp_goal, rownames=["A3Z goal"], colnames=["MP goal"]))
    print(f"\nclock difference on matches (s): {ok.time_diff_s.value_counts().sort_index().to_dict()}")
    print(f"MoneyPuck shots in these games not matched by A3Z: "
          f"{len(mp[mp.game_id.isin(a3z.game_id.unique())]) - len(ok)}")

    a3z.drop(columns=["team_mp", "shooter_n"]).to_csv(a.out_csv, index=False)
    print(f"\nwrote {a.out_csv}")


if __name__ == "__main__":
    main()
