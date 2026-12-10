-- Give the replay-inclusive number its own zero-sum intercept.
--
-- 0005 stored one `alpha`, fitted on pre-shot shifts only -- correct, because the pre-shot number
-- is the one scored against real goals and the post-shot window is downstream of the result.
-- calibrate.ts then applied that same alpha to BOTH stored columns. The full shifts are several
-- times larger (the replay is where the describable detail lands: 820 post-shot features against
-- 163 pre-shot ones), so an intercept sized for the small shifts barely offsets the big ones and
-- xg_adjusted_full drifts upwards. Measured at c3: the 214 goals summed to 51.81 against a
-- MoneyPuck baseline of 41.31, a 25% inflation, which made the same goal read 67.0% on the shot
-- explorer and 44.4% on the goals page.
--
-- One alpha cannot balance both: the two columns carry different shifts, so they need different
-- offsets to land on the same baseline. This adds a second intercept, fitted on the full shifts
-- and applied only to the full columns. `alpha` keeps its meaning and its pre-shot fit, so
-- nothing about the validated number changes.
--
-- Nullable, because rows written before this migration have no second fit. Readers should treat
-- NULL as "fall back to alpha", which is exactly the old behaviour.

ALTER TABLE calibrations ADD COLUMN alpha_full DOUBLE PRECISION;
