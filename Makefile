# Shortcuts. Run `make` (or `make help`) to list them.
PY := .venv/bin/python

.PHONY: help setup run-dash stop-dash run run-captions stop-run watch dry-run status discover rebuild test lint migrate-status \
        schedule-install schedule-status schedule-uninstall \
        annotate-setup annotate annotate-pilot annotate-dry recompute calibrate goals eval-gold \
        run-xg-dash stop-xg-dash test-annotate

help:  ## list the shortcuts
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-20s %s\n", $$1, $$2}'

setup:  ## create .venv and install the project (editable) with its dependencies
	python3 -m venv .venv && $(PY) -m pip install -e ".[dev]"

run-dash:  ## start the dashboard at http://127.0.0.1:5057 (auto-reloads on code changes)
	.venv/bin/flask --app dashboard/app.py run --debug --port 5057

stop-dash:  ## stop the dashboard
	-@pkill -f "dashboard/app.py" && echo "dashboard stopped" || echo "dashboard was not running"

run:  ## full pipeline run: discover, captions, MoneyPuck data, alignment
	$(PY) -m xg.pipeline run --trigger manual

run-captions:  ## pipeline run without alignment (no video frames)
	$(PY) -m xg.pipeline run --trigger manual --max-align 0

stop-run:  ## stop a pipeline run in progress (Ctrl-C: it's recorded as failed; frames read so far are kept)
	-@pkill -INT -f "xg.pipeline" && echo "run stopping" || echo "no run in progress"

watch:  ## follow the latest run's log (Ctrl-C to stop watching; the run keeps going)
	@tail -n 30 -f "$$(ls -t data/logs/run_*.log | head -1)"

dry-run:  ## show what a run would do; no network
	$(PY) -m xg.pipeline run --dry-run

status:  ## queue, YouTube cooldown and recent runs
	$(PY) -m xg.pipeline status

discover:  ## find new replays on YouTube (official API only)
	$(PY) -m xg.pipeline discover

rebuild:  ## rebuild the database from data/raw, offline
	XG_OFFLINE=1 $(PY) -m xg.pipeline rebuild

test:  ## run the unit tests
	$(PY) -m unittest discover tests

lint:  ## check style and find unused code (ruff; see [tool.ruff] in pyproject.toml)
	$(PY) -m ruff check src tests dashboard

migrate-status:  ## list database migrations and whether they're applied
	$(PY) -m xg.db.migrate status

schedule-install:  ## install the weekly job (Mondays 03:00)
	$(PY) -m xg.install_schedule install

schedule-status:  ## is the weekly job installed?
	$(PY) -m xg.install_schedule status

schedule-uninstall:  ## remove the weekly job
	$(PY) -m xg.install_schedule uninstall

# --- commentary -> xG (annotate/, Node) -------------------------------------
# Reads the same Postgres warehouse. The schema belongs to the Python migrations above;
# this side only reads and writes rows.
NPM := npm --prefix annotate

annotate-setup:  ## install the Node dependencies for annotate/
	$(NPM) install

annotate-pilot:  ## annotate 50 shots (free tier; check the output before a full run)
	$(NPM) run annotate -- --limit 50

annotate:  ## annotate every shot not done yet (resumable; stops when the day's quota runs out)
	$(NPM) run annotate

annotate-dry:  ## show the prompt for 2 shots; calls no model, writes nothing
	$(NPM) run annotate -- --dry-run --limit 2

recompute:  ## re-score stored features against the current coefficients; no model calls
	$(NPM) run annotate -- --recompute

calibrate:  ## normalise the adjusted xG and score it against real goals
	$(NPM) run calibrate

goals:  ## re-rank the goals by their commentary (total xG held fixed); writes data/out/ table + slide figures
	$(NPM) run goals
	$(PY) -m xg.reports.goals_figures

eval-gold:  ## score extraction against the hand-labelled gold set
	$(NPM) run eval-gold

run-xg-dash:  ## start the xG dashboard at http://127.0.0.1:5058
	$(NPM) run dash

run-xg-dash-lan:  ## serve the xG dashboard to the local network, behind a one-off key
	@k=$$(openssl rand -hex 16); ip=$$(ipconfig getifaddr en0 2>/dev/null || echo 127.0.0.1); \
	echo "Open on another machine:  http://$$ip:5058?key=$$k"; \
	XG_DASH_HOST=0.0.0.0 XG_DASH_KEY=$$k $(NPM) run dash

stop-xg-dash:  ## stop the xG dashboard
	@# tsx runs it as "src/server.ts" from inside annotate/, so match on that, not the full path.
	-@pkill -f "tsx src/server.ts" && echo "xG dashboard stopped" || echo "xG dashboard was not running"

test-annotate:  ## run the annotator's unit tests
	$(NPM) test
