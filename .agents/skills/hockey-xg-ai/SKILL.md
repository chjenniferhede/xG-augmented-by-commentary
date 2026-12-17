---
name: hockey-xg-ai
description: Context and working rules for the xG-augmented-by-commentary repo (SARG hockey_xg_ai), which adjusts MoneyPuck expected goals (xG) using details an LLM extracts from NHL broadcast commentary, with feature weights fitted on All Three Zones (A3Z) tracking. Use for any task in this repo, such as running or changing the pipeline, the annotator, the dashboards, the coefficients or the A3Z weight fit, or explaining results.
---

# hockey_xg_ai: working in this repo

This repo links NHL shots to the broadcast commentary around them. A language model tags
details like screens and cross-ice passes, each backed by a verbatim quote. Those tags shift
MoneyPuck's xG in log-odds. Nine of the weights were fitted on All Three Zones (A3Z) hand
tracking.

**Read before doing real work:**
- `TRANSFER.md`: what the project is, design decisions, what failed, known issues, next steps.
  Section 2 lists the rules below in full.
- `README.md`: setup and the headline results table.
- `annotate/README.md`: model providers and annotator settings.

Don't restate their history or numbers from memory. Read the file and cite it.

## Rules you must follow

1. **A3Z data is private and the repo is public.** Never commit A3Z sheets, matched shot tables
   or any per-shot file derived from them (`data/a3z/`, anything A3Z-derived under `data/out/`).
   Fitted weights and aggregate scores in `results/` are fine. Credit "Shot tracking by All
   Three Zones (Corey Sznajder)" in anything you produce from it. Credit MoneyPuck for xG and
   shot data.
2. **The Postgres warehouse is shared.** When `DATABASE_URL` is set, several commands rewrite
   rows the whole team reads. Ask the user before running them (see the table below).
3. **Never read out, print or commit `.env`.** It holds the database password and API keys.
   Only `.env.example` is tracked.
4. **Run `git status` before any commit** and check nothing from `data/` (other than
   intended files in `data/out/`), `annotate/gold/*.json` or `.env` is staged. Don't commit or
   push unless the user asks.
5. **Keep captions and video frames private.** That's why `data/` is gitignored and why the xG
   dashboard only listens on localhost unless a key is set.

## Setup

Requires Python 3.10+, plus Node.js and npm for `annotate/`.

```sh
make setup            # .venv + `pip install -e ".[dev]"` (the `xg` package in src/xg/)
cp .env.example .env  # then add keys; never commit it
make annotate-setup   # Node deps for annotate/
make test             # Python tests, no keys or data needed
make test-annotate    # TypeScript tests
```

Without `DATABASE_URL`, the Python side uses local SQLite in `data/db/`. The annotator and
the xG dashboard need Postgres.

## Commands: safe vs. ask first

`make help` lists everything.

| Safe to run (local, read-only or no network) | Ask the user first |
|---|---|
| `make test`, `make test-annotate`, `make lint` | `make annotate`, `make annotate-pilot`: call the model API and write to the shared DB |
| `npm --prefix annotate run typecheck` | `make recompute`, `make calibrate`: rewrite every adjusted xG in the shared DB |
| `make dry-run`: shows what a run would do, no network | `make goals`: overwrites the committed `data/out/goals.csv` snapshot the report cites |
| `make annotate-dry`: prints the prompt for 2 shots, no model call | `make run`, `make run-captions`, `make discover`: call YouTube |
| `npm --prefix annotate run calibrate -- --dry` | `make rebuild`, `xg-migrate`: write to whichever DB is configured |
| `make status`, `make migrate-status` | `make schedule-install`: installs a weekly job |
| `make run-xg-dash` (read-only apart from unsaved sliders) | Pipeline dashboard action buttons (`make run-dash`): call YouTube and write to the DB, and ignore the YouTube cooldown |
| | `xg-a3z-load-shots`, `xg-a3z-match`, `xg-a3z-fit`: need private A3Z sheets and overwrite `results/` |

## Where things live

- `src/xg/`: Python package. `pipeline.py` (discover → captions → MoneyPuck → align),
  `align_video.py` (scoreboard OCR), `sources/`, `db/` (connection + migrations), `a3z/`
  (load, match, fit, crosscheck), `reports/` (slide figures).
- `annotate/src/`: TypeScript extraction, scoring and the xG dashboard.
  - `coefficients.ts`: weights and log-odds maths. **The source of truth for weights.**
  - `vocabulary.ts`: the closed list of codes the model may return.
  - `prompt.ts` and `schema.ts`: what the model is told and must return.
  - `annotate.ts`: the run loop (fetch, call model, verify quotes, score, save).
  - `calibrate.ts`, `goals.ts`, `server.ts` (dashboard, port 5058).
- `dashboard/`: Flask pipeline dashboard (port 5057).
- `results/`: committed fit outputs (`weights.csv`, `evaluation.csv`, `model.json`).
- `tests/`: Python tests. TypeScript tests sit next to their files as `*.test.ts`.

## Common changes

**Change a weight.**
1. Edit `annotate/src/coefficients.ts`.
2. Bump `COEFF_VERSION` so old and new rows can be told apart.
3. Run `make test-annotate`.
4. Applying it to stored rows needs `make recompute`. Ask first.

Set a weight that didn't hold up to 0 rather than deleting the code.

**Change what the model is asked.**
1. Edit `prompt.ts` / `vocabulary.ts` / `schema.ts`.
2. Bump `PROMPT_VERSION` in `schema.ts`.
3. Check the output with `make annotate-dry` before any real run.

**Change the database schema.**
1. Add the next numbered file in `src/xg/db/migrations/<warehouse|ops>/`, following the
   existing pairs (`.sql` for SQLite, `.postgres.sql` where Postgres differs).
2. The TypeScript side never changes the schema.

**Refit the weights** (only with authorised A3Z sheets in `data/a3z/2024/game_sheets/` and
MoneyPuck's 2024 shot file in `data/raw/moneypuck/`):
1. Run `xg-a3z-load-shots`, then `xg-a3z-match`, then `xg-a3z-fit --no-constant` (exclude the intercept here because it is calculated separately in calibrate.ts to preserve MoneyPuck’s total xG)
2. Keep the game-level 80/20 split (seed 2024). Shots from one game must never be split
   between train and test.

**Use the fitted model.** `from xg.a3z.fit_weights import predict`, then
`predict("results/a3z_fit_2024_no_constant/model.json", shots)`. `shots` needs
`xg_moneypuck` and the feature columns.

## Things that are easy to get wrong

- **The 0.2265 → 0.2143 log-loss gain was measured on A3Z's human tags, not the AI's tags.**
  It shows the features carry information beyond MoneyPuck. It does not show the extraction is
  accurate, which hasn't been validated on held-out data. Never present it as the
  commentary model's score.
- **That score uses every raw fitted weight.** The app holds three at 0 (one-timer,
  behind-net pass, tip by a teammate), so the app's exact configuration has no test score.
- **Two adjusted columns.** `xg_adjusted_pre` uses only commentary before the shot and is the
  only one scored against goals. `xg_adjusted_full` adds replay talk, which can reveal the
  result. Use it for description only. Each has its own intercept (`alpha`, `alpha_full`).
- **Every tag needs a verbatim quote that appears in the supplied text.** Timing (pre or post)
  comes from where the quote sits in the transcript, not from the model's label.
- **The model returns tags; TypeScript does the arithmetic.** Don't have an LLM produce xG
  numbers.
- **Samples differ.** `data/out/` is a saved 19-game, 129-goal snapshot. The live dashboard
  covers 30 games / 3,022 shots. The A3Z fit used ~23,000 shots. Say which one any number
  comes from.
- **`used_in_app` in `results/*/weights.csv` is stale.** Trust `coefficients.ts`.
- **Some API models are unavailable.** `gemini-2.5-*` models refuse new keys. Use the models
  listed in `.env.example` / `annotate/README.md`. Free tiers allow about 20 requests a day
  per model.
- **After a YouTube block the pipeline pauses itself.** Don't work around the cooldown.

## When you finish a change

Run the relevant tests (`make test`, `make test-annotate`, `make lint`). Report which files you
changed. Point out anything that would need a shared-DB command to take effect, rather than
running it.
