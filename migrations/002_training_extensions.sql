-- =============================================================
-- OpenGYM · 002_training_extensions
--
-- Adds the normalized columns behind three features that already round-trip through
-- `user_state.state_json` (the snapshot carries all of S, so nothing here is required for the
-- app to work). These columns exist so the relational tables — which is what the admin views
-- and any reporting read — stay a faithful picture rather than a partial one.
--
--   · set classification   workout_sets.set_type / result
--   · rep ranges           routine_exercises.reps_min / reps_max
--   · alternatives         routine_exercises.alternatives
--   · substitutions        workout_entries.planned_exercise_id / substituted
--
-- Every column is nullable or carries a default that reproduces the old behaviour, so existing
-- rows keep their meaning and no backfill is needed.
--
-- Run once in Supabase SQL Editor. Safe to re-run: IF NOT EXISTS throughout.
-- 001_initial_schema.sql is deliberately left untouched.
-- =============================================================

-- ---------- how a set was classified -------------------------------------
-- Two independent axes rather than one enum: a warm-up can still be failed, and a working set
-- can be invalid. Defaults reproduce exactly what every existing row already means.
ALTER TABLE workout_sets
  ADD COLUMN IF NOT EXISTS set_type VARCHAR(10) NOT NULL DEFAULT 'working',
  ADD COLUMN IF NOT EXISTS result   VARCHAR(10) NOT NULL DEFAULT 'completed';

ALTER TABLE workout_sets DROP CONSTRAINT IF EXISTS workout_sets_set_type_chk;
ALTER TABLE workout_sets ADD  CONSTRAINT workout_sets_set_type_chk
  CHECK (set_type IN ('working', 'warmup'));

ALTER TABLE workout_sets DROP CONSTRAINT IF EXISTS workout_sets_result_chk;
ALTER TABLE workout_sets ADD  CONSTRAINT workout_sets_result_chk
  CHECK (result IN ('completed', 'failed', 'invalid'));

-- ---------- rep ranges ----------------------------------------------------
-- `default_reps` stays the top of the range, which is what the double-progression policy
-- already treated it as, so no existing row changes meaning. `reps_min` below it makes it a
-- range; NULL means a single rep target.
ALTER TABLE routine_exercises
  ADD COLUMN IF NOT EXISTS reps_min INTEGER,
  ADD COLUMN IF NOT EXISTS reps_max INTEGER;

-- ---------- alternatives --------------------------------------------------
-- The exercises you are willing to swap in when the machine is taken. JSONB rather than a
-- join table: it is a short ordered list owned entirely by one routine exercise, never queried
-- across users, and it travels in plan files as-is.
ALTER TABLE routine_exercises
  ADD COLUMN IF NOT EXISTS alternatives JSONB;

-- ---------- substitutions -------------------------------------------------
-- The log has to say what was actually done. `exercise_id` is therefore always the exercise
-- performed; `planned_exercise_id` records what the routine had asked for when they differ, so
-- adherence can still be reported without the history lying about which lift was trained.
ALTER TABLE workout_entries
  ADD COLUMN IF NOT EXISTS planned_exercise_id TEXT,
  ADD COLUMN IF NOT EXISTS substituted BOOLEAN NOT NULL DEFAULT FALSE;

-- Reporting reads "everything that was not an ordinary working set" far more often than the
-- ordinary case, so the index is partial and stays small.
CREATE INDEX IF NOT EXISTS idx_workout_sets_classified
  ON workout_sets (user_id, set_type, result)
  WHERE set_type <> 'working' OR result <> 'completed';
