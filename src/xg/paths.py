"""Where the project's data lives.

Everything is under one data root: `data/` in the repo by default, or the folder in the
XG_DATA_DIR environment variable (a relative path is taken relative to the repo). Settings are
also read from the repo's .env file.

    raw/                          source data as downloaded
      moneypuck/                  season shot zips, shots_<season>.csv, games/<season>/<game_id>.csv
      nhl/                        boxscores, schedule responses
      youtube/captions/           <video_id>.json: caption track + video metadata
      youtube/frames/<video_id>/  scoreboard crops + index.json (OCR readings)
    db/moneypuck.sqlite           the warehouse, when DATABASE_URL is unset (else Postgres schema warehouse)
    db/pipeline.sqlite            operations, when DATABASE_URL is unset (else Postgres schema ops)
    logs/                         one log file per pipeline run
    a3z/<season>/                 All Three Zones (private, never commit): game_sheets/*.xlsx,
                                  a3z_shots.csv (xg.a3z.load_shots), a3z_matched.csv (xg.a3z.match_moneypuck)

Outside the data root, results/ in the repo holds committed summaries, e.g. the fitted weights.
"""
import os
from pathlib import Path

from dotenv import load_dotenv


def _repo_root() -> Path:
    """The repo checkout this package is running from.

    Found by walking up from this file to the directory holding pyproject.toml, rather
    than by counting parents: the data root, results/ and .env all hang off it, and a
    wrong answer here silently sends every path somewhere empty.
    """
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "pyproject.toml").is_file() or (parent / ".git").exists():
            return parent
    return here.parent.parent.parent  # src/xg/paths.py -> repo root


ROOT = _repo_root()
load_dotenv(ROOT / ".env")

_data = Path(os.environ.get("XG_DATA_DIR", "data")).expanduser()
DATA = (_data if _data.is_absolute() else ROOT / _data).resolve()

RAW = DATA / "raw"
MONEYPUCK = RAW / "moneypuck"
NHL = RAW / "nhl"
CAPTIONS = RAW / "youtube" / "captions"
FRAMES = RAW / "youtube" / "frames"
DB_DIR = DATA / "db"
WAREHOUSE_DB = DB_DIR / "moneypuck.sqlite"
OPS_DB = DB_DIR / "pipeline.sqlite"
LOGS = DATA / "logs"
LOCK_FILE = DB_DIR / "pipeline.lock"
A3Z = DATA / "a3z"
RESULTS = ROOT / "results"
