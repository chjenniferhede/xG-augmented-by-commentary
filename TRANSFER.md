# Technology Transfer Plan

This file is for whoever picks up this project next, and for the AI assistant helping them. The
[README](README.md) covers setup commands and the headline results, and our group research report
(`hockey_xg_ai_GX_JH_HL_KT.pdf`, submitted to SARG) has the full methods and numbers. This file
covers the rest: how the pieces fit together, why we built them the way we did, what didn't work,
what's still broken, and where we'd go next.

Written December 2026 by the Fall 2026 SARG team (Grace Xu, Jennifer He, Hank Li, Ken Tian),
mentored by Tad Berkery under Dr. Anton Dahbura.

---

## 1. What the project is

**Expected goals (xG)** is the probability that a shot becomes a goal. Public xG models, such as
[MoneyPuck](https://moneypuck.com), are built from the NHL's play-by-play feed. That feed records
where the shot came from, the shot type, the score and the manpower situation. It does not record
whether the goalie was screened, whether the puck was passed across the ice first, or whether the
shooter was alone in the slot. These are some of the biggest things that decide whether a shot goes
in, and broadcast commentators say them out loud all the time ("he never saw it," "backdoor,
nobody home").

So the question we asked was: **can an AI model that reads broadcast commentary add the missing
context back into a public xG model?**

The system has four parts:

1. **Collect.** Find full-game NHL replays on YouTube, download their captions, and load
   MoneyPuck's shot data for the same game.
2. **Align.** Read the scoreboard clock from video frames so every caption line can be matched to
   game time, and so to the shots around it.
3. **Extract.** Send the commentary around each shot to a language model. It returns details from
   a fixed list of 39 codes (screen, cross-ice pass, breakaway and so on), each with a confidence
   score and the exact quote that supports it.
4. **Adjust.** Turn those details into a shift in log-odds on top of MoneyPuck's xG. The weights
   for nine of the details were fitted on hand-tracked shot data from All Three Zones (A3Z).

There are two dashboards for exploring the results. Section 3 covers them.

### Where it stands (December 2026)

| Piece | Status |
|---|---|
| Pipeline | Works end to end. 58 replays found, 51 with captions, **30 games aligned**, **3,022 shots** linked to commentary. |
| Extraction | Every aligned shot has been annotated (coefficient version `c4`; see Known issues for 50 stragglers). |
| Feature weights | Nine fitted on A3Z 2024–25 tracking. Held-out log loss **0.2265 (MoneyPuck) → 0.2143** on 4,541 shots from games the fit never saw. |
| Goals-only model | Re-ranks goals by chance quality with total xG held fixed. Shown on the dashboard's Goals page. |
| Extraction accuracy | **Not yet validated on held-out data.** This is the biggest gap. See section 8. |

One distinction matters more than anything else in this project. **The 0.2143 result shows that
the details (screens, cross-ice passes, and so on) carry real information beyond MoneyPuck. It does
not show that our AI extracts those details accurately from commentary.** The fit used A3Z's
human-tracked tags, not our AI's tags. Closing that gap is the natural next research step.

---

## 2. Rules you must not break

Read these before touching data or running anything against the shared database.

- **All Three Zones data is licensed to us privately.** Our mentor's terms: don't forward the
  links, don't put the data in a public repo, and credit A3Z in anything we produce. This repo is
  public. Never commit A3Z sheets, matched shot tables, or any per-shot file derived from them. Fitted
  weights and aggregate scores are fine. The credit line we use is **"Shot tracking by All Three
  Zones (Corey Sznajder)."** Ask Tad for access; don't go looking for the files elsewhere.
- **Check `git status` before every commit.** `.gitignore` keeps `data/` out except for
  `data/out/`, which holds results we chose to publish. If you write anything A3Z-derived under
  `data/out/`, make sure it's ignored first.
- **YouTube terms are an open question.** Replay discovery uses the official YouTube Data API.
  Captions and frames are pulled with unofficial tools (`youtube-transcript-api`, `yt-dlp`). Our
  mentor's rule was to never do anything against a service's terms of service, and we never got a
  final answer on whether this counts. Settle it with your mentor before scaling up. Keep captions
  and frames private: they are why `data/` and `annotate/gold/*.json` are gitignored, and why the
  xG dashboard refuses to listen beyond localhost without a key.
- **The Postgres warehouse is shared.** `make annotate`, `make recompute` and `make calibrate`
  rewrite rows everyone reads. Tell the group before you run them, and don't run them in the
  middle of someone else's demo or analysis.
- **Never commit `.env`.** It holds the database password and API keys. Only `.env.example` is
  tracked.
- **Credit MoneyPuck** wherever you use their xG or shot data.

---

## 3. How the repository is organized

```
README.md            setup, headline results, data sources
TRANSFER.md          this file
Makefile             every common command (`make help` lists them)
pyproject.toml       Python package and dependencies
.env.example         every setting, with comments

src/xg/              Python: collect, align, store, fit
  pipeline.py        the weekly run: discover -> captions -> MoneyPuck -> align
  align_video.py     scoreboard OCR and the video-to-game-clock offsets
  ratelimit.py       YouTube request budget and the cooldown after a block
  sources/           YouTube discovery, captions, NHL schedule, MoneyPuck
  db/                connection, migrations (SQLite locally, Postgres when DATABASE_URL is set)
  a3z/               load A3Z sheets, match them to MoneyPuck, fit and evaluate the weights,
                     and cross-check our AI's tags against A3Z (crosscheck.py)
  reports/           figures for the slides

annotate/            TypeScript: extraction, scoring, calibration, the xG dashboard
  src/vocabulary.ts  the closed list of details the model may return
  src/prompt.ts      what the model is told
  src/annotate.ts    the run loop: fetch, call the model, verify quotes, score, save
  src/coefficients.ts  the weights and the log-odds maths (the most important file)
  src/calibrate.ts   zero-sum normalisation and scoring against real goals
  src/goals.ts       the goals-only re-ranking
  src/server.ts      the xG dashboard (Hono, server-rendered)

dashboard/           Flask: the pipeline dashboard (queue, runs, alignment quality)
results/             committed fit outputs: weights, held-out scores, model.json
data/                local data, gitignored except data/out/
tests/               Python unit tests (`make test`); TypeScript tests via `make test-annotate`
```

The Python and TypeScript halves share one Postgres schema, which belongs to the Python migrations in
`src/xg/db/migrations/`. The TypeScript side never changes the schema; it only reads and writes rows.

### The two dashboards

| | Pipeline dashboard | xG dashboard |
|---|---|---|
| Start with | `make run-dash` | `make run-xg-dash` |
| Address | http://127.0.0.1:5057 | http://127.0.0.1:5058 |
| For | Is the data coming in? Queue, runs, YouTube cooldown, alignment quality | What did we find? Shot explorer, Goals page, How it works |
| Careful | Its action buttons call YouTube and write to the shared database | Read-only, except the "what if" sliders, which aren't saved |

The xG dashboard's **Shot explorer** lets you search by player and see MoneyPuck's number, the
adjusted number, and the quotes that moved it. The **How it works** page shows the A3Z validation
feature by feature. The Shot explorer was the centre of our final demo.

---

## 4. Getting set up

Follow **Get started** in the README. A fresh `make setup && make test` takes under a minute and
needs no keys or data.

What you need beyond that depends on what you want to do:

| To... | You need |
|---|---|
| Run tests, read results | Nothing |
| Look at the dashboards with our data | `DATABASE_URL` for the shared Supabase project (ask the previous team or your mentor) and Node.js for the xG dashboard |
| Fetch new games | A `YOUTUBE_API_KEY` (free, Google Cloud console) |
| Annotate new shots | `GOOGLE_GENERATIVE_AI_API_KEY` (free from Google AI Studio) or a Groq/OpenRouter key |
| Refit the weights | Authorised A3Z 2024–25 game sheets in `data/a3z/2024/game_sheets/`, plus MoneyPuck's 2024 shot file |

Without `DATABASE_URL`, the Python pipeline falls back to a local SQLite file in `data/db/`. The
annotator and the xG dashboard need Postgres.

A laptop is enough for all of it. Scoreboard OCR runs on the CPU and the language model is called
over an API.

---

## 5. Reproducing the key results

| Result | How to reproduce | Needs |
|---|---|---|
| Held-out log loss 0.2265 → 0.2143, and the per-feature table | `xg-a3z-load-shots`, `xg-a3z-match`, `xg-a3z-fit --no-constant`. Outputs go to `results/a3z_fit_2024_no_constant/` | A3Z sheets |
| Using the fitted model on new shots | `predict("results/a3z_fit_2024_no_constant/model.json", shots)` from `xg.a3z.fit_weights` | A frame with `xg_moneypuck` and the feature columns |
| Every adjusted xG in the database | `make recompute` re-scores stored features against `coefficients.ts`. No model calls | Shared DB (coordinate first) |
| Calibration and scores against real goals | `make calibrate` (or `npm --prefix annotate run calibrate -- --dry` to print without writing) | Shared DB |
| Goals-only ranking and slide figures | `make goals` writes `data/out/goals.csv` and the figures. This overwrites the saved 19-game run the report cites (see section 8) | Shared DB (read-only) |
| Extraction for new shots | `make annotate-pilot`, check the output, then `make annotate` | Model key, shared DB |
| AI tags vs. A3Z on the 15 games both cover | `A3Z_DIR=<folder with the A3Z zips> xg-a3z-crosscheck`. Writes to `data/out/a3z/`, which is gitignored | A3Z zips, shared DB (read-only) |

The fit splits by **game**, not by shot: 80% of games for training, 20% held out, seed 2024. Shots
from the same game share a goalie, a score state and a broadcast, so a shot-level split would leak
information between training and test.

---

## 6. Design decisions and why we made them

**MoneyPuck as the baseline, not our own model.** The proposal had us building baseline xG models
in weeks 4–5. We used MoneyPuck's published xG instead and spent that time on collecting and
aligning commentary, which turned out to be most of the work. Adjusting a respected public number
also makes the result easier to explain.

**Log-odds, not a multiplier.** A multiplier on a probability either pushes it past 1 for good
chances or does almost nothing for bad ones. Adding in log-odds has the same effect on the odds at
every starting point and can't leave [0, 1]. The formula, in `coefficients.ts`:

```
adjusted = sigmoid( alpha + logit(MoneyPuck xG) + relevance × Σ weight × confidence )
```

The model also rates how relevant the commentary is to this particular shot, from 0 to 1. The sum
is scaled by that relevance, and if it's below 0.3 the shift is zero. The total shift for one shot is
capped at ±2 in log-odds, however many details pile up.

**The AI never produces the number.** The model returns tags, confidences and quotes. TypeScript
does the arithmetic, and the explanation shown on the dashboard is generated from that arithmetic,
so the two can't disagree.

**Every tag needs a verbatim quote, and we check it.** If the quote isn't actually in the text we
sent, the tag is dropped. This is our main defence against a small model inventing hockey.

**Two adjusted numbers, on purpose.** The commentary window runs past the shot, so it often contains
the result ("SCORES!"). A model that reads that is reporting, not predicting. `xg_adjusted_pre` uses
only words spoken before the shot and is the only number scored against goals. `xg_adjusted_full`
adds the replay talk, which is where most of the screen and deflection detail is, and is for
description only.

**Zero-sum calibration.** An intercept (`alpha`) is fitted so the adjusted numbers sum to the same
total as MoneyPuck's. The commentary moves expected goals between shots; it doesn't create them. The
full column has its own intercept (`alpha_full`), explained in section 7.

**Goals-only model with a fixed budget.** Commentators rarely describe a goal until the replay, so
an honest all-shots model had almost nothing to work with on goals (see section 7). If every shot in
the set is a goal, the replay can't give the result away. With no misses to learn from, though, any
adjustment would push every goal up, so the total is pinned to MoneyPuck's total for the same goals.
The output is an ordering of goals by chance quality, not a better-calibrated xG.

**Fitted weights are the effect on top of MoneyPuck.** That's why a rebound scramble has a
*negative* weight (−0.35). Rebounds do make goals likelier, but MoneyPuck already credits them, so
the extra effect is negative. Our original hand-set weights double-counted that.

**Weights that didn't hold up are set to zero, not deleted.** The tag is still recorded, and turning
it back on is a one-number change in `coefficients.ts`. Every weight change bumps `COEFF_VERSION` so
old and new rows can be told apart.

**Slow and safe on YouTube.** The pipeline runs weekly with a request budget, reads single frames
rather than downloading video, deletes frame images once a video's alignment passes, and pauses
itself after any block. Raw downloads are the source of truth; `make rebuild` recreates the
database from them offline.

---

## 7. What we tried that didn't work

- **Turning play-by-play into text.** The proposal had a language model read the last few
  play-by-play events before each shot. Rephrasing the event feed can't reveal anything the feed
  doesn't record, like a screen or an unrecorded pass, so we went looking for people describing the
  play instead.
- **Social media.** Posts on X, Bluesky and Reddit game threads have timestamps, but it was very
  hard to tie a post to one specific shot, and most added little detail. The X pilot was mixed to
  poor.
- **Radio.** Radio calls are the most descriptive source, since announcers have to describe what
  listeners can't see. We couldn't find a historical archive we were clearly allowed to collect at
  scale, and recording or transcribing streams raised terms-of-service problems.
- **Other video and tracking sources.** The NHL Goal Visualizer worked for a single goal but didn't
  scale. Two Stathletes/Big Data Cup files turned out to be anonymised AHL games that couldn't be
  joined to our NHL shots. Full-game YouTube replays and A3Z tracking were what remained.
- **Player names as timing anchors.** Before scoreboard OCR, we lined captions up with shots by
  where the shooter's name was said. That could be 15–70 seconds off, which is enough to attach a
  phrase to the wrong shot.
- **An all-shots model using pre-shot commentary only.** This was the honest version and we built
  it first. It barely moved anything: in the saved 19-game run, pre-shot commentary changed 3 of 129
  goals, against 90 once replay talk was included. Commentators describe a chance after it happens.
  That's what led to the goals-only model.
- **Hand-set weights.** Version `c1` used weights we set from what's publicly known about shot
  quality. Once A3Z data arrived, the fit disagreed in places, most clearly on rebounds (above) and
  screens (fitted at 1.51, nearly three times our guess of 0.55).
- **Odd-man rushes left out by mistake.** We excluded `odd_man_rush` as "already in MoneyPuck's
  model." The fit says otherwise: 1.01 on top of MoneyPuck, from 466 training shots.
  It went into the app in `c4`, but only re-annotated rows carry it, because the old prompt told the
  model not to use the tag.
- **Tips by a teammate.** The fit came out at −0.78, which makes no hockey sense. On a tip, A3Z
  credits the tipper and MoneyPuck sometimes credits the original shooter, so many tips didn't match
  between the two sources. The weight is held at 0 until matching improves.
- **One-timers and passes from behind the net.** The fit couldn't tell either from zero (p = 0.28
  and 0.77), so both are held at 0.
- **One intercept for both adjusted columns.** The replay column carries much bigger shifts (820
  replay tags against 163 pre-shot ones at the time), so an intercept sized for the pre-shot column
  let the full column drift upward. The goals summed to 25% more than MoneyPuck's total, and the
  same goal showed 67% on one page and 44% on another. Migration `0007_alpha_full.sql` added a
  separate intercept for the full column.
- **`gemini-2.5-*` models.** Google returns "no longer available to new users" for new keys. Use
  the models listed in `.env.example` and `annotate/README.md`.
- **Free model tiers at scale.** Google's free quota is per model and we measured about 20 requests
  a day on some. The annotator rotates through several models and is resumable, but a full corpus
  still takes days. Free tiers may also train on what you send, which matters because captions are
  supposed to stay private. A paid tier costs a few dollars for the whole corpus.

---

## 8. Known issues

- **Extraction accuracy is unmeasured on held-out data.** We compared our AI's tags against A3Z on
  15 games (1,162 matched shots, `xg-a3z-crosscheck`). When the AI tagged a detail, A3Z also
  logged it about 40% of the time overall, from roughly 75% for one-timers and passes into the slot
  down to about 30% for screen-or-traffic tags and cross-ice passes. The AI catches only a small
  share of what A3Z logs (11 of 176 tracked one-timers, for example), which is partly expected:
  commentators don't describe every play. This was an exploratory check, not a held-out evaluation.
  Note that the comparison groups our codes loosely ("screen" includes traffic, "cross-ice" includes
  backdoor passes).
- **The A3Z fit over-predicts overall.** On the test games, the adjusted model's average
  prediction was 9.0% against an actual goal rate of 7.5%. Log loss still improved, but calibration
  didn't. Breakaways got worse on both scores. Fitting an intercept as well (`xg-a3z-fit` without
  `--no-constant`) scores better (0.2084) but doesn't match the app's formula.
- **The app's exact configuration has no test score.** 0.2143 uses every raw fitted weight; the app
  holds three at zero. Scoring the app's version needs the private shot-level test set.
- **50 rows were still on coefficient version `c3`** after the last full run on December 10. They
  have `coeff_version = 'c3'` in `commentary_xg`. Recompute or re-annotate them.
- **`data/out/` is a saved snapshot, not the live database.** The committed `goals.csv` is the
  19-game, 129-goal run from November 2026 that the research report cites. The dashboard's Goals
  page reads all 30 games live, so its numbers differ. If you rerun `make goals`, say which run any
  quoted number comes from.
- **Most weights are still guesses.** Nine are fitted; the other 30 codes use hand-set values
  (some, like the data-correction flags, deliberately zero). `traffic_heavy` (0.4) is the one to
  check first: it was the third most common tag on goals in the saved run.
- **`results/*/weights.csv` has a stale `used_in_app` column.** It was written before
  `odd_man_rush` joined the app. `coefficients.ts` is the source of truth.
- **Replay matching gaps.** Some replays have captions but no matching MoneyPuck game data, so
  their shots never reach the database. `make status` and the pipeline dashboard list them.
- **YouTube blocks.** After a block (we hit a 403 on December 10) the pipeline pauses itself.
  The pipeline dashboard's action buttons don't respect that pause, so don't use them during a
  cooldown.
- **No ROC-AUC or reliability plot in the final results.** `calibrate.ts` computes reliability
  bins, but we never reported them.

---

## 9. Where to go next

In rough order of value:

1. **Validate the extraction.** Fit the weights on *our AI's* tags instead of A3Z's, on held-out
   games, and see whether the log-loss gain survives. A labelled gold set (`make eval-gold` has the
   tooling) would let you compare models and prompts on evidence instead of guesswork.
2. **Fix tip matching**, then refit `deflect_off_teammate`. Accepting either the tipper or the
   original shooter as a match is the obvious first thing to try.
3. **More games.** 30 games is enough to show the idea works and not enough for per-team or
   per-broadcaster analysis. Settle the YouTube question first.
4. **Score the app's exact configuration** and add ROC-AUC and a reliability plot, so every quoted
   number matches what the dashboard shows.
5. **Test whether some broadcast crews are more useful than others.** The goals model already has
   a per-game budget option, which stops a talkative crew from pulling xG away from a quieter one.
6. **Fit on more A3Z seasons** if access allows, and check whether the weights are stable from year
   to year.
7. **Move to a paid model tier** for faster, private annotation.

---

## 10. Getting oriented in your first week

1. Read the README, then this file.
2. `make setup && make test`.
3. Get `DATABASE_URL` from your mentor or the previous team, then `make run-xg-dash`. Search for a
   player you know in the Shot explorer and read the quotes behind a few big changes. This is the
   fastest way to see what the system does and where it goes wrong.
4. Read `annotate/src/coefficients.ts` top to bottom. Most decisions in this project show up there.
5. Run `make annotate-dry` to see exactly what the model is sent.
6. Read `src/xg/a3z/fit_weights.py` to see how the weights are fitted and tested.

### If you're using an AI assistant

The repo includes skills for Claude Code (`.claude/skills/`) and Codex (`.agents/skills/`) that
point the assistant here and cover day-to-day work in the repo. Tell it about the rules in section
2 at the start of a session, especially the A3Z and shared-database ones. An assistant will happily
run `make recompute` or stage a CSV if you let it.

---

## 11. Credits

Shot tracking by All Three Zones (Corey Sznajder), shared with us privately and not
redistributable. Shot data and xG from [MoneyPuck](https://moneypuck.com). Schedules from the NHL
web API. Broadcast captions from YouTube.
