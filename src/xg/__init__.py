"""xG augmented by commentary: NHL expected-goals adjusted by broadcast commentary.

Layout:
    paths            where the project's data lives (reads XG_DATA_DIR)
    ratelimit        rate limiting for every outbound request
    ops              telemetry and the work queue (ops database)
    raw_store        reading and writing raw source files
    db/              connections, versioned migrations, load provenance
    sources/         getting data in: YouTube, MoneyPuck, the NHL game API
    align_video      video time <-> game time, from the broadcast clock
    pipeline         the weekly run that drives the stages above
    a3z/             fitting the commentary weights on All Three Zones shots
    reports/         figures and tables for the results

Submodules are deliberately NOT imported here. Importing `xg` must stay cheap and
side-effect-free: `xg.paths` reads the environment at import time (the tests set
XG_DATA_DIR first), and the analysis modules pull in pandas, matplotlib and
statsmodels. Import what you need, e.g. `from xg import ops`.
"""

__version__ = "0.1.0"

__all__ = ["__version__"]
