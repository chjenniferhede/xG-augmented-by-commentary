# xG augmented by commentary

This project studies whether NHL broadcast commentary adds useful context to expected goals
(xG). It links shots to the words spoken around them, extracts details such as screens and
cross-ice passes, and adjusts MoneyPuck's xG.

The project is descriptive, not a live prediction system: commentary during a replay can describe
what already happened. The version using only words spoken before the shot is kept separate from
the richer version that also uses replay commentary.

## Get started

You need Python 3.10 or later. To run the commentary tools, you also need Node.js and npm.

```sh
make setup
cp .env.example .env
make test
```

The tests run locally and need no keys or downloaded data. To fetch new games, add a
`YOUTUBE_API_KEY` to `.env`, then run:

```sh
make run                 # find replays, load captions and shot data, align video to game time
make run-dash            # local pipeline dashboard at http://127.0.0.1:5057
```

To run the commentary analysis, install its dependencies and set up a Postgres warehouse with
`DATABASE_URL`, data loaded into it, and a model API key in `.env` (see
[.env.example](.env.example)). The Python pipeline can use local SQLite; the commentary tools
connect to Postgres.

```sh
make annotate-setup
make annotate-pilot      # try 50 shots
make run-xg-dash         # local results dashboard at http://127.0.0.1:5058
```

`make help` lists the available commands. For details about the annotation process and model
settings, see [annotate/README.md](annotate/README.md).

## How the project is organized

- **Collect and prepare data:** [src/xg/pipeline.py](src/xg/pipeline.py) finds NHL full-game
  replays, loads captions and MoneyPuck shot data, and matches video time to the game clock.
- **Read the commentary:** [annotate/](annotate/) extracts shot-related details and keeps the
  exact supporting quote, so results can be checked.
- **Fit and evaluate weights:** [src/xg/a3z/fit_weights.py](src/xg/a3z/fit_weights.py) keeps
  data preparation, training/test splitting, training, prediction, and evaluation in separate
  functions. `condition()` prepares the matched shots; `predict()` can load a saved model and add
  predictions to a new shot table.
- **Keep results reproducible:** the Python code is an installable package under `src/xg/`;
  `make` provides the common commands. Generated summaries and figures are in `results/` and
  `data/out/`.

The pipeline keeps downloaded and processed data under `data/` (or the folder set by
`XG_DATA_DIR`). Raw data is not committed to the repository.

## Computing needs and design choices

A laptop is enough: scoreboard reading runs on the CPU, and commentary is sent to the configured
language-model API (the default free tier has a limited daily quota). Python libraries are listed
in [pyproject.toml](pyproject.toml); the commentary app's JavaScript libraries are in
[annotate/package.json](annotate/package.json).

Downloaded raw files are the source of truth; `make rebuild` recreates the local database from
them. A feature is kept only when its quoted evidence appears in the supplied commentary.
Pre-shot and replay commentary are scored separately so replay talk cannot be presented as
pre-shot evidence.

## Results and validation

The feature-weight model was trained using All Three Zones shot tracking matched to MoneyPuck
shots from the 2024–25 season. Entire games—not individual shots—were assigned to training or
test sets. The fit used 80% of games; the results below are from the other 20% (seed 2024).
For both measures, lower is better: log loss penalizes confident misses, while the Brier score
measures average squared error between predicted chances and outcomes.

| Model, on held-out games | Log loss | Brier score |
|---|---:|---:|
| MoneyPuck xG | 0.2265 | 0.0614 |
| MoneyPuck plus an overall correction | 0.2263 | 0.0617 |
| MoneyPuck plus all fitted feature weights | **0.2143** | **0.0596** |
| All fitted weights plus an overall correction | **0.2084** | **0.0589** |

The 0.2143 result uses every raw fitted weight; it is **not the exact set of weights currently
used by the app**. The 0.2084 result also includes an overall correction not used by the app.
The app holds three effects at zero (see
[annotate/src/coefficients.ts](annotate/src/coefficients.ts)). Two were held because their
training-set p-values showed no clear effect (`one_timer`: 0.28; `behind_net_feed`: 0.77). The
teammate-tip weight was held because A3Z and MoneyPuck can identify different shooters on a tip.
These decisions use training evidence or a data-matching concern, not the held-out test scores.
The exact app configuration's test score is not reported because the shot-level test data is
private and unavailable in this repository.
The overall-correction row is a control: it shows that a single global adjustment does not
explain the improvement from the feature weights.

These scores test features recorded by A3Z; they do **not** by themselves show that the
commentary-reading system identifies those features accurately. That needs its own held-out
evaluation. Replay-inclusive commentary is for explanation, not prediction; only pre-shot
commentary avoids using information revealed after the shot.

The score files and fitted weights are committed in [results/](results/), so they can be read
without the private shot-level input. See [results/README.md](results/README.md) for what each
file contains.

## Refit the feature weights

The fit uses licensed All Three Zones (A3Z) game sheets. If you have authorized access, keep
them private and place the 2024–25 sheets here:

```text
data/a3z/2024/game_sheets/
```

Make sure MoneyPuck's 2024 season shot file is also available under `data/raw/moneypuck/`, then
run:

```sh
xg-a3z-load-shots
xg-a3z-match
xg-a3z-fit                 # fit with an overall correction
xg-a3z-fit --no-constant  # fit feature weights without that correction
```

The commands create intermediate shot tables under `data/a3z/` and write `model.json`, the
summary CSVs, and held-out scores to `results/`. Use `--season 2023` (for example) to select
another season. Do not commit the A3Z sheets or intermediate shot-level files.

`predict()` accepts either the fitted model or its saved file. Give it a new frame containing
`xg_moneypuck` and the feature columns:

```python
from xg.a3z.fit_weights import predict

predictions = predict("results/a3z_fit_2024_no_constant/model.json", new_shots)
```

Regenerate the committed slide figures with `xg-goals-figures`. Run `make goals` to rebuild both
the goal ranking table and the figures.

## Data sources and access

- **MoneyPuck:** public NHL shot and play-by-play data, available at
  [moneypuck.com/data.htm](https://moneypuck.com/data.htm). The project downloads the data it
  needs; credit MoneyPuck when using it.
- **NHL:** public game and schedule information from the
  [NHL web API](https://api-web.nhle.com/).
- **YouTube:** replay discovery uses the
  [YouTube Data API](https://developers.google.com/youtube/v3) and requires your own API key.
  Captions and video frames are retrieved through unofficial tools; review YouTube's terms and
  keep downloaded material private.
- **All Three Zones (A3Z):** Corey Sznajder's project tracks NHL microstats, including shots and
  passing context. See the [A3Z project site](https://www.allthreezones.com/) and its
  [data access page](https://www.allthreezones.com/a3z-data-links.html). The data access page
  may require a member login; the creator's [Patreon page](https://www.patreon.com/CSznajder)
  describes access to raw data. Access and terms can change, so check the current terms directly.
  The A3Z sheets used for this project were shared privately and cannot be redistributed here.

The committed summaries do not include the private A3Z sheets or raw captions. You can run the
tests and inspect the results without either dataset; reproducing the A3Z fit requires authorized
access to the sheets.

## Handoff

### What we tried and what did not work

- **Three weights are zero in the app.** Two had no clear effect in the training data; the tip
  feature could not be matched reliably between A3Z and MoneyPuck. The fitted values and reasons
  are in [annotate/src/coefficients.ts](annotate/src/coefficients.ts).
- **Replay commentary carries most of the detail.** In the current 129-goal sample, pre-shot
  commentary changed 3 goals' xG, compared with 90 when replay commentary was included. This
  supports describing goals after the fact, not claiming a live prediction improvement.
- **Data matching limits coverage.** Sixteen replays currently have no matching MoneyPuck game
  data, so improving replay-to-game matching is a practical next step.
- **The free model quota is slow.** We measured about 20 requests per day per model; annotating a
  larger collection can take days. Provider quotas can change.

### Where to continue

Read this README first, then [src/xg/pipeline.py](src/xg/pipeline.py) for the data workflow,
[src/xg/a3z/fit_weights.py](src/xg/a3z/fit_weights.py) for conditioning and model fitting, and
[annotate/README.md](annotate/README.md) for commentary extraction. The next research step is a
held-out, game-level evaluation of the commentary extraction itself; other useful work is
improving replay matching and fitting on more A3Z seasons when authorized data is available.

For a transfer, an incoming group should be able to get oriented from this README and the code
alone. A meeting with them is still expected, but it should add context and answer questions
rather than replace written handoff documentation.
