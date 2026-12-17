"""Cross-check: what our LLM pulled from the commentary vs. what All Three Zones tracked.

Data: All Three Zones (A3Z), by Corey Sznajder. The data is licensed to the team: never commit it,
never copy it into this repo, and credit A3Z in anything made from it. This module reads the A3Z
zips where they are (set A3Z_DIR) and writes its results under data/out/a3z/, which git ignores
(see .gitignore). Only aggregate numbers from it belong anywhere public.

For every shot in our database that A3Z also tracked (same game, period, team, clock within
MATCH_TOL seconds), it asks, per feature pair (our code <-> A3Z's column):
  - when the LLM tagged it, how often A3Z logged it too   ("A3Z agrees")
  - when A3Z logged it, how often the LLM tagged it        ("LLM caught")
Commentators describe only some plays, so "LLM caught" is expected to be low; "A3Z agrees" is the
number that says whether the extraction is right when it does speak.

    A3Z_DIR=~/Desktop/A3Z_Data xg-a3z-crosscheck

The labels pair our codes with A3Z columns loosely: "Screen / traffic" counts any of our screen or
traffic codes, and "Cross-ice pass" also counts our backdoor code (see PAIRS).
"""

from __future__ import annotations

import datetime as dt
import io
import json
import os
import re
import sys
import zipfile
from pathlib import Path

import pandas as pd

from xg.db import open_connection
from xg.paths import DATA  # loads .env

OUT = DATA / "out" / "a3z"
MATCH_TOL = 3  # seconds between MoneyPuck's clock and A3Z's
GOAL_TOL = 20  # wider window for goals, which are rare enough not to be confused

# Our playoff games that A3Z tracked, and the file inside the A3Z zips that holds each one's shots.
# The zips are found by searching A3Z_DIR, so it doesn't matter which folder they sit in.
# Older files are named by series and game number, not by game ID.
GAMES = {
    2019030121: "First Round/Blue Jackets-Lightning/Game 1 Shots.xlsx",
    2020030316: "Game Archive/MTL-VGK/Game 6 Shots.xlsx",
    2022030117: "Game Sheets/30117 BOS vs. FLA.xlsx",
    2022030415: "Game Sheets/30415 VGK vs. FLA.xlsx",
    2022030126: "Game Sheets/30126 TB vs. TOR.xlsx",
    2022030314: "Game Sheets/30314 CAR vs. FLA.xlsx",
    2024030157: "Playoffs/Game Stats/30157 WPG vs. STL.xlsx",
    # The "Game Stats" file named 30167 is really game 30166 (its own Game ID and date say so).
    2024030167: "Playoffs/Passing Stats/30167 DAL vs. COL.xlsx",
    2025030111: "Playoff Game Log/30111 BUF vs. BOS.xlsx",
    2025030121: "Playoff Game Log/30121 TB vs. MTL.xlsx",
    2025030411: "Playoff Game Log/30411 CAR vs. VGK.xlsx",
    2025030413: "Playoff Game Log/30413 CAR vs. VGK.xlsx",
    2025030415: "Playoff Game Log/30415 CAR vs VGK.xlsx",
    # Regular-season games A3Z also tracked (2 of our 9).
    2019020803: "Shot Game Log/20803 EDM @ CGY.xlsx",
    2019021036: "Shot Game Log/21036 WSH @ NYR.xlsx",
}


def _a1(a) -> str:
    v = a.get("a1_zone")
    return "" if v is None or pd.isna(v) else str(v).lower()


# (label, our feature codes, test on the A3Z row). Only pairs with a fair A3Z twin are listed;
# features like quick release or goalie position have none.
PAIRS = [
    ("Cross-ice pass", {"cross_ice_pass", "backdoor"}, lambda a: "rr" in _a1(a)),
    ("Pass from behind the net", {"behind_net_feed"}, lambda a: "el" in _a1(a)),
    ("Pass into the slot", {"slot_feed"}, lambda a: a.get("sc") == "y"),
    ("One-timer", {"one_timer"}, lambda a: a.get("shot_type") == "o"),
    ("Screen / traffic", {"screen_opponent", "screen_own_defender", "traffic_heavy"},
     lambda a: a.get("screen") == "y"),
    ("Breakaway", {"breakaway"},
     lambda a: bool(re.match(r"^1\s*(on|-|v)\s*0", str(a.get("oddman") or "")))),  # "1 on 0"
    ("Tipped by a teammate", {"deflect_off_teammate"}, lambda a: a.get("shot_type") == "t"),
    ("Rebound / scramble", {"second_chance_scramble"}, lambda a: a.get("shot_type") == "r"),
    ("No pass before the shot", {"no_pass_perimeter"}, lambda a: not _a1(a) and pd.isna(a.get("a1"))),
]

# A3Z renamed columns over the years; map every spelling to one name.
COLS = {
    "period": "period", "time": "time", "strength": "strength", "team": "team", "shooter": "shooter",
    "shot type": "shot_type", "a1": "a1", "a1 zone": "a1_zone", "a2 zone": "a2_zone",
    "sc": "sc", "sog": "sog", "screen": "screen", "rush": "situation", "situation": "situation",
    "oddman": "oddman", "odd man": "oddman", "g": "g",
}


# A3Z sometimes uses two-letter codes where the NHL uses three.
TEAM_ALIASES = {"TB": "TBL", "LA": "LAK", "NJ": "NJD", "SJ": "SJS"}


def team(code) -> str:
    t = re.sub(r"[^A-Z]", "", str(code).upper())
    return TEAM_ALIASES.get(t, t)


def remaining_seconds(t) -> int | None:
    """A3Z's clock is time LEFT in the period, typed as m:ss but stored by Excel as h:mm."""
    if isinstance(t, (dt.time, dt.datetime)):
        return t.hour * 60 + t.minute
    if isinstance(t, dt.timedelta):
        return int(t.total_seconds() // 60)
    if isinstance(t, (int, float)) and not pd.isna(t) and 0 <= t < 1:  # Excel day fraction
        minutes = round(t * 1440)
        return (minutes // 60) * 60 + minutes % 60
    m = re.match(r"^\s*(\d{1,2}):(\d{2})", str(t))
    return int(m[1]) * 60 + int(m[2]) if m else None


def norm(v):
    if isinstance(v, str):
        return v.strip().lower()
    return v


def find_member(root: Path, member: str) -> bytes:
    for z in sorted(root.rglob("*.zip")):
        with zipfile.ZipFile(z) as zf:
            if member in zf.namelist():
                return zf.read(member)
    raise FileNotFoundError(f"{member} is in none of the zips under {root}")


def load_a3z(root: Path, game_id: int) -> pd.DataFrame:
    book = pd.ExcelFile(io.BytesIO(find_member(root, GAMES[game_id])))
    raw = pd.read_excel(book, sheet_name=0)
    id_col = next((c for c in raw.columns if str(c).strip().lower() == "game id"), None)
    if id_col is not None:
        ids = pd.to_numeric(raw[id_col], errors="coerce").dropna()
        ids = ids[ids >= 10000]  # skip stray time cells typed into the column
        if len(ids) and int(ids.mode()[0]) != game_id % 100000:
            print(f"  note: {GAMES[game_id]} says Game ID {int(ids.mode()[0])}; "
                  f"check it is really {game_id}")
    raw.columns = [COLS.get(re.sub(r"[?:]", "", str(c)).strip().lower()) for c in raw.columns]
    df = raw.loc[:, [c for c in dict.fromkeys(raw.columns) if c]]
    df = df.loc[:, ~df.columns.duplicated()]
    df = df[df["period"].notna() & df["team"].notna() & df["shooter"].notna()].copy()
    for c in ("shot_type", "sc", "sog", "screen", "situation", "oddman", "g", "a1_zone", "a2_zone"):
        if c in df:
            df[c] = df[c].map(norm)
    df["period"] = pd.to_numeric(df["period"], errors="coerce")
    df["team"] = df["team"].map(team)
    rem = df["time"].map(remaining_seconds)
    # Periods are 20 minutes, playoff overtime included; regular-season overtime is 5.
    regular_season = (game_id // 10000) % 100 == 2
    length = df["period"].map(lambda p: 300 if regular_season and p == 4 else 1200)
    df["elapsed"] = length - rem
    df = df[df["elapsed"].notna() & df["period"].notna()]
    df["a3z_row"] = range(len(df))
    return df


def our_shots(game_ids: list[int]) -> pd.DataFrame:
    con = open_connection("warehouse")
    ids = ",".join(str(int(g)) for g in game_ids)
    rows = con.execute(
        "SELECT s.game_id, s.event_id, s.period, s.clock, s.team, s.shooter, s.result, s.goal, "
        "       s.x_goal, c.features "
        "  FROM shot_commentary_split s LEFT JOIN commentary_xg c USING (game_id, event_id) "
        f" WHERE s.game_id IN ({ids}) ORDER BY s.game_id, s.event_id").fetchall()
    con.close()
    df = pd.DataFrame(rows, columns=["game_id", "event_id", "period", "clock", "team", "shooter",
                                     "result", "goal", "x_goal", "features"])
    m = df["clock"].str.split(":", expand=True).astype(int)
    df["elapsed"] = m[0] * 60 + m[1]
    df["team"] = df["team"].map(team)
    df["annotated"] = df["features"].notna()
    df["features"] = df["features"].map(lambda f: json.loads(f) if isinstance(f, str) else (f or []))
    df["codes"] = df["features"].map(lambda fs: {f["code"] for f in fs})
    return df


def our_goals_from_csv(game_ids: list[int]) -> pd.DataFrame:
    """Fallback when the database is unreachable: the goals `make goals` exported (goals only)."""
    df = pd.read_csv(DATA / "out" / "goals.csv", dtype={"features": str})
    df = df[df["game_id"].isin(game_ids)].copy()
    m = df["clock"].str.split(":", expand=True).astype(int)
    df["elapsed"] = m[0] * 60 + m[1]
    df["team"] = df["team"].map(team)
    df["goal"] = True
    df["annotated"] = True
    df["codes"] = df["features"].fillna("").map(lambda s: {t.split(":")[0] for t in s.split() if t})
    return df


def match(ours: pd.DataFrame, a3z: pd.DataFrame) -> list[tuple[int, int, int]]:
    """One-to-one pairs (our row, A3Z row, seconds apart), closest first."""
    cands = []
    for i, s in ours.iterrows():
        same = a3z[(a3z["period"] == s["period"]) & (a3z["team"] == s["team"])]
        for j, a in same.iterrows():
            d = abs(int(a["elapsed"]) - int(s["elapsed"]))
            if d <= MATCH_TOL:
                # a goal should meet a goal: prefer it when two attempts are seconds apart
                penalty = 0 if bool(s["goal"]) == (a.get("g") == "y") else 1
                cands.append((d + penalty, d, i, j))
    used_i, used_j, pairs = set(), set(), []
    for _, d, i, j in sorted(cands):
        if i not in used_i and j not in used_j:
            used_i.add(i)
            used_j.add(j)
            pairs.append((i, j, d))
    # Second pass for goals only: A3Z sometimes logs a goal's clock a few seconds off. Goals are
    # rare, so a goal by the same team in the same period within GOAL_TOL seconds is the same goal.
    goal_cands = []
    for i, s in ours[ours["goal"].astype(bool)].iterrows():
        if i in used_i:
            continue
        same = a3z[(a3z["period"] == s["period"]) & (a3z["team"] == s["team"]) & (a3z.get("g") == "y")]
        for j, a in same.iterrows():
            d = abs(int(a["elapsed"]) - int(s["elapsed"]))
            if j not in used_j and d <= GOAL_TOL:
                goal_cands.append((d, i, j))
    for d, i, j in sorted(goal_cands):
        if i not in used_i and j not in used_j:
            used_i.add(i)
            used_j.add(j)
            pairs.append((i, j, d))
    return pairs


def main() -> None:
    root = os.environ.get("A3Z_DIR")
    if not root:
        sys.exit("Set A3Z_DIR to the folder holding the A3Z zips (e.g. ~/Desktop/A3Z_Data).")
    root = Path(root).expanduser()
    try:
        ours = our_shots(list(GAMES))
    except Exception as e:  # e.g. the Supabase project is paused
        print(f"Database unreachable ({str(e).splitlines()[0][:90]}...);\n"
              "falling back to data/out/goals.csv: GOALS ONLY, no saves or misses.\n")
        ours = our_goals_from_csv(list(GAMES))
    rows, per_game = [], []
    for gid in GAMES:
        a3z = load_a3z(root, gid)
        mine = ours[ours["game_id"] == gid]
        if not set(mine["team"]) <= set(a3z["team"]):
            print(f"  {gid}: teams differ (ours {sorted(set(mine['team']))}, A3Z {sorted(set(a3z['team']))}); skipped")
            continue
        pairs = match(mine, a3z)
        goals_ours = int(mine["goal"].sum())
        goals_matched = sum(bool(mine.loc[i, "goal"]) for i, _, _ in pairs)
        per_game.append({"game_id": gid, "our_shots": len(mine), "a3z_attempts": len(a3z),
                         "matched": len(pairs), "our_goals": goals_ours, "goals_matched": goals_matched})
        for i, j, d in pairs:
            s, a = mine.loc[i], a3z.loc[j]
            row = {"game_id": gid, "event_id": int(s["event_id"]), "period": int(s["period"]),
                   "clock": s["clock"], "team": s["team"], "shooter": s["shooter"], "goal": bool(s["goal"]),
                   "annotated": bool(s["annotated"]), "seconds_apart": d,
                   "llm_codes": " ".join(sorted(s["codes"])),
                   "a3z_shot_type": a.get("shot_type"), "a3z_a1_zone": a.get("a1_zone"),
                   "a3z_sc": a.get("sc"), "a3z_screen": a.get("screen"), "a3z_oddman": a.get("oddman")}
            for label, codes, test in PAIRS:
                row[f"llm:{label}"] = bool(s["codes"] & codes)
                row[f"a3z:{label}"] = bool(test(a))
            rows.append(row)

    OUT.mkdir(parents=True, exist_ok=True)
    shots = pd.DataFrame(rows)
    shots.to_csv(OUT / "crosscheck_shots.csv", index=False)
    games = pd.DataFrame(per_game)
    games.to_csv(OUT / "crosscheck_games.csv", index=False)

    def agreement(df: pd.DataFrame, scope: str) -> list[dict]:
        out = []
        for label, _, _ in PAIRS:
            llm, a3 = df[f"llm:{label}"], df[f"a3z:{label}"]
            both = int((llm & a3).sum())
            out.append({"scope": scope, "feature": label, "shots": len(df),
                        "llm_tagged": int(llm.sum()), "a3z_logged": int(a3.sum()), "both": both,
                        "a3z_agrees": both / llm.sum() if llm.sum() else None,
                        "llm_caught": both / a3.sum() if a3.sum() else None,
                        "a3z_base_rate": a3.mean() if len(df) else None})
        return out

    annotated = shots[shots["annotated"]]
    summary = pd.DataFrame(agreement(annotated, "all annotated shots")
                           + agreement(annotated[annotated["goal"]], "goals"))
    summary.to_csv(OUT / "crosscheck_summary.csv", index=False)

    print("Data: All Three Zones (Corey Sznajder)\n")
    print(games.to_string(index=False))
    t = games.sum(numeric_only=True)
    print(f"\nMatched {int(t['matched'])} of {int(t['our_shots'])} of our shots "
          f"({int(t['goals_matched'])} of {int(t['our_goals'])} goals) in {len(games)} games; "
          f"{int(annotated.shape[0])} matched shots have an LLM annotation.\n")
    fmt = lambda v: "  -  " if v is None or pd.isna(v) else f"{100 * v:4.0f}%"
    for scope in summary["scope"].unique():
        print(f"== {scope}")
        print(f"  {'feature':26} {'LLM tagged':>10} {'A3Z logged':>10} {'both':>5} {'A3Z agrees':>11} "
              f"{'LLM caught':>11} {'A3Z base rate':>14}")
        for r in summary[summary["scope"] == scope].itertuples():
            print(f"  {r.feature:26} {r.llm_tagged:>10} {r.a3z_logged:>10} {r.both:>5} {fmt(r.a3z_agrees):>11} "
                  f"{fmt(r.llm_caught):>11} {fmt(r.a3z_base_rate):>14}")
        print()
    print(f"Wrote {OUT}/crosscheck_summary.csv, crosscheck_games.csv, crosscheck_shots.csv (git-ignored)")


if __name__ == "__main__":
    main()
