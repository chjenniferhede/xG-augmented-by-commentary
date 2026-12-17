"""Getting data in from each external source, one module per source.

    discover          NHL full-game replays, via the official YouTube Data API
    load_transcript   a replay's English captions -> videos, captions
    moneypuck          MoneyPuck play-by-play and shots for one game
    games             the games table, from the NHL's public game API

Every module here writes to the warehouse through `xg.db` and makes its outbound
requests through `xg.ratelimit`. Import the modules directly; nothing is
re-exported, so that pandas and the other heavy dependencies stay lazy.
"""
