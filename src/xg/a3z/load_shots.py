"""Load All Three Zones (A3Z) game sheets into one shot table.

    xg-a3z-load-shots [--season 2024]
    xg-a3z-load-shots <game-sheets-dir> <out.csv> --moneypuck <shots_2024.csv>

With no paths it reads data/a3z/<season>/game_sheets/ and data/raw/moneypuck/shots_<season>.csv
and writes data/a3z/<season>/a3z_shots.csv (see xg/paths.py).

A3Z tracks one game per .xlsx file. Shots sit on the "Tracking" tab (or "Raw" in the older
template), one row per shot attempt, with zone entries and exits logged in extra columns on the
same sheet. This keeps only the shot rows and writes one CSV with one row per shot.

Nothing here is matched to MoneyPuck yet, and no column is interpreted beyond what A3Z's own
Definitions tab states: yes/blank flags become 1/0, everything else is kept as the raw code.

A3Z data is shared with us privately: keep the sheets and this script's output out of the repo
(data/ is gitignored), and credit All Three Zones in anything built from it.
"""
import argparse
import collections
import csv
import datetime as dt
import functools
import glob
import os
import re

import openpyxl

from xg.paths import A3Z, MONEYPUCK

# Header names differ between the two templates; map both to one name.
ALIASES = {
    "shot type": "shot_type",
    "screen": "screen",
    "rush": "rush",
    "situation": "rush",
    "oddman": "oddman",
    "odd man": "oddman",
    "state": "state",
    "home score state": "state",
    "game id": "game_id",
    "a1 zone": "a1_zone",
    "a2 zone": "a2_zone",
    "a3 zone": "a3_zone",
    "sc": "sc",
    "sog": "sog",
    "g": "goal",
}
KEEP = ["period", "time", "strength", "team", "shooter", "shot_type", "a1", "a2", "a3",
        "a1_zone", "a2_zone", "a3_zone", "sc", "sog", "screen", "rush", "origin", "context",
        "oddman", "goal", "state", "goalie", "game_id"]
FLAGS = ["sc", "sog", "screen", "goal"]
OUT_COLS = ["season", "game_id", "file", "period", "clock_remaining_s", "clock_raw", "strength",
            "team", "shooter", "shot_type", "a1", "a2", "a3", "a1_zone", "a2_zone", "a3_zone",
            *FLAGS, "rush", "origin", "context", "oddman", "state", "goalie"]


def norm_header(h) -> str:
    key = re.sub(r"[?:]", "", str(h or "")).strip().lower()
    return ALIASES.get(key, key.replace(" ", "_"))


def text(v) -> str:
    return "" if v is None else str(v).strip()


def clock_seconds(v):
    """The period clock (time remaining), as seconds. None if it can't be read.

    Typed into Excel, "18:32" is usually stored as the time of day 18:32:00, i.e. hours:minutes,
    so a value with a nonzero hour is read as minutes:seconds.
    """
    if isinstance(v, dt.datetime):
        v = v.time()
    if isinstance(v, dt.time):
        return v.hour * 60 + v.minute if v.hour else v.minute * 60 + v.second
    if isinstance(v, dt.timedelta):
        s = int(round(v.total_seconds()))
        return s // 60 if s >= 3600 else s
    if isinstance(v, (int, float)) and 0 <= v < 1:  # Excel day fraction
        s = int(round(v * 86400))
        return s // 60 if s >= 3600 else s
    m = re.fullmatch(r"(\d{1,2}):(\d{2})(?::00)?", text(v))
    return int(m[1]) * 60 + int(m[2]) if m else None


def flag(v) -> int:
    return 1 if text(v).lower().startswith("y") else 0


# A3Z writes some teams with two letters where MoneyPuck uses three.
TEAM_CODES = {"NJ": "NJD", "TB": "TBL", "LA": "LAK", "SJ": "SJS"}


def file_teams(path):
    """The two teams in a file name like '20001 BUF vs. NJ.xlsx', in MoneyPuck's codes."""
    name = os.path.splitext(os.path.basename(path))[0].split(" ", 1)[1].upper()
    teams = (t.strip() for t in re.split(r"\s+VS\.*\s+", name))  # "vs", "Vs.", "vs.." all occur
    return frozenset(TEAM_CODES.get(t, t) for t in teams)


def moneypuck_teams(mp_csv):
    """game_id -> its two teams, from a MoneyPuck season shots file."""
    teams = {}
    with open(mp_csv, newline="") as fh:
        for r in csv.DictReader(fh):
            teams.setdefault(r["game_id"], frozenset((r["homeTeamCode"], r["awayTeamCode"])))
    return teams


def resolve_game_id(path, sheet_ids, mp_teams, report):
    """Which game this file really is.

    A3Z writes the game ID twice, in the file name and in the sheet's Game ID column, and in a
    few dozen files the two disagree (and some file-name IDs are reused). The teams in the file
    name are reliable, so keep whichever candidate MoneyPuck says was between those two teams.
    """
    file_id = os.path.basename(path).split()[0]
    teams = file_teams(path)
    candidates = [file_id] + [g for g in sheet_ids if g != file_id]
    good = [g for g in candidates if mp_teams.get(g) == teams]
    if not good:
        report["files left out (no ID matches the teams)"][
            f"{os.path.basename(path)}: tried {candidates}"] += 1
        return None
    if good[0] != file_id:
        report["game ID taken from the sheet, not the file name"][
            f"{os.path.basename(path)} -> {good[0]}"] += 1
    return good[0]


def cell(row, col, key):
    """The value under a column name, or None when this sheet has no such column."""
    i = col.get(key)
    return row[i] if i is not None and i < len(row) else None


def load_file(path, season, report, mp_teams):
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    sheet = "Tracking" if "Tracking" in wb.sheetnames else wb.sheetnames[0]
    rows = wb[sheet].iter_rows(values_only=True)
    header = [norm_header(h) for h in next(rows)]
    col = {}
    for i, h in enumerate(header):
        if h in KEEP and h not in col:  # first occurrence wins ("Result" appears twice)
            col[h] = i
    missing = [k for k in KEEP if k not in col]
    if missing:
        report["files missing columns"][f"{os.path.basename(path)}: {missing}"] += 1

    out = []
    sheet_ids = collections.Counter()
    for r in rows:
        get = functools.partial(cell, r, col)
        if not (text(get("period")) and text(get("team")) and text(get("shooter"))):
            report["rows skipped (not a shot)"][""] += 1
            continue
        secs = clock_seconds(get("time"))
        if secs is None:
            report["rows skipped (unreadable clock)"][
                f"{os.path.basename(path)} {get('time')!r}"] += 1
            continue
        sid = text(get("game_id")).split(".")[0]
        if sid:
            sheet_ids[sid] += 1
        rec = {k: text(get(k)) for k in KEEP if k not in ("time", "game_id")}
        for k in ("shooter", "a1", "a2", "a3", "goalie", "period"):
            rec[k] = rec[k].split(".")[0]  # 91.0 -> 91
        for k in ("shot_type", "a1_zone", "a2_zone", "a3_zone", "rush", "origin", "context"):
            rec[k] = rec[k].lower()
        for k in FLAGS:
            rec[k] = flag(get(k))
        rec.update(season=season, file=os.path.basename(path),
                   clock_remaining_s=secs, clock_raw=text(get("time")))
        out.append(rec)
    wb.close()

    gid = resolve_game_id(path, [g for g, _ in sheet_ids.most_common()], mp_teams, report)
    if gid is None:
        return []
    for rec in out:
        rec["game_id"] = gid
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("sheets_dir", nargs="?", help="default: data/a3z/<season>/game_sheets")
    ap.add_argument("out_csv", nargs="?", help="default: data/a3z/<season>/a3z_shots.csv")
    ap.add_argument("--season", type=int, default=2024, help="season start year, e.g. 2024")
    ap.add_argument("--moneypuck",
                    help="MoneyPuck shots CSV for the same season, used only to look up each "
                         "game's two teams (default: data/raw/moneypuck/shots_<season>.csv)")
    a = ap.parse_args()
    a.sheets_dir = a.sheets_dir or str(A3Z / str(a.season) / "game_sheets")
    a.out_csv = a.out_csv or str(A3Z / str(a.season) / "a3z_shots.csv")
    a.moneypuck = a.moneypuck or str(MONEYPUCK / f"shots_{a.season}.csv")

    report = collections.defaultdict(collections.Counter)
    mp_teams = moneypuck_teams(a.moneypuck)
    files = sorted(glob.glob(os.path.join(a.sheets_dir, "*.xlsx")))
    per_file = {f: load_file(f, a.season, report, mp_teams) for f in files}

    # Two files resolving to the same game would double-count its shots: keep the first.
    seen = {}
    shots = []
    for f, rows in per_file.items():
        if not rows:
            continue
        gid = rows[0]["game_id"]
        if gid in seen:
            report["files left out (same game as another file)"][
                f"{os.path.basename(f)} = {seen[gid]}"] += 1
            continue
        seen[gid] = os.path.basename(f)
        shots.extend(rows)

    with open(a.out_csv, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=OUT_COLS)
        w.writeheader()
        w.writerows(shots)

    print(f"{len(files)} files -> {len(shots)} shots, {len({s['game_id'] for s in shots})} games")
    print(f"goals {sum(s['goal'] for s in shots)}, on goal {sum(s['sog'] for s in shots)}")
    for k in ("sc", "screen"):
        print(f"{k}: {sum(s[k] for s in shots)}")
    for k in ("shot_type", "rush", "oddman", "strength"):
        print(f"{k}: {dict(collections.Counter(s[k] for s in shots).most_common(12))}")
    for name, c in report.items():
        print(f"\n{name}: {sum(c.values())}")
        for key, n in c.most_common(8):
            if key:
                print(f"   {n}  {key}")
    print(f"\nwrote {a.out_csv}")


if __name__ == "__main__":
    main()
