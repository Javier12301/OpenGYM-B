-- ============================================================
-- OpenGYM · 001_initial_schema.sql
-- Run once in Supabase SQL Editor (Dashboard → SQL Editor → New query)
-- Safe to re-run: uses IF NOT EXISTS / CREATE OR REPLACE throughout
-- ============================================================

-- ============================================================
-- 0. EXTENSIONS
-- ============================================================
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ============================================================
-- 1. HELPER FUNCTIONS
-- ============================================================

-- Converts a JavaScript Date.now() epoch (ms) to TIMESTAMPTZ.
-- epoch_ms = 0 is treated as the Unix epoch so a first-sync returns everything.
CREATE OR REPLACE FUNCTION epoch_ms_to_ts(epoch_ms BIGINT)
RETURNS TIMESTAMPTZ
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT TO_TIMESTAMP(epoch_ms / 1000.0);
$$;

-- Returns TRUE when the calling user has role = 'admin' in profiles.
CREATE OR REPLACE FUNCTION is_admin()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = auth.uid() AND role = 'admin'
  );
$$;

-- Generic trigger function that stamps updated_at = NOW() on every row mutation.
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- ============================================================
-- 2. PROFILES
-- ============================================================
CREATE TABLE IF NOT EXISTS profiles (
  id           UUID          PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
  email        TEXT,
  name         TEXT,
  role         VARCHAR(20)   NOT NULL DEFAULT 'user',
  is_disabled  BOOLEAN       NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  deleted_at   TIMESTAMPTZ
);

CREATE OR REPLACE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON profiles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 3. USER_SETTINGS
-- ============================================================
CREATE TABLE IF NOT EXISTS user_settings (
  user_id          UUID         PRIMARY KEY REFERENCES profiles ON DELETE CASCADE,
  unit             VARCHAR(10)  NOT NULL DEFAULT 'kg',
  rest_sec         INTEGER      NOT NULL DEFAULT 90,
  sound            BOOLEAN      NOT NULL DEFAULT TRUE,
  keep_awake       BOOLEAN      NOT NULL DEFAULT TRUE,
  lang             VARCHAR(10)  NOT NULL DEFAULT 'en',
  theme            VARCHAR(20)  NOT NULL DEFAULT 'dark',
  accent           VARCHAR(20)  NOT NULL DEFAULT 'blue',
  body             VARCHAR(20),
  target_weight    NUMERIC(5,2),
  effort_scale     VARCHAR(10)  NOT NULL DEFAULT 'none',
  gif_size         VARCHAR(20)  NOT NULL DEFAULT 'full',
  reminder_enabled BOOLEAN      NOT NULL DEFAULT FALSE,
  reminder_time    VARCHAR(5),
  reminder_tz      TEXT,
  week_schedule    JSONB        NOT NULL DEFAULT '{}',
  day_overrides    JSONB        NOT NULL DEFAULT '{}',
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE TRIGGER trg_user_settings_updated_at
  BEFORE UPDATE ON user_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 4. CUSTOM_EXERCISES
-- ============================================================
CREATE TABLE IF NOT EXISTS custom_exercises (
  id                UUID         PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id           UUID         NOT NULL REFERENCES profiles ON DELETE CASCADE,
  name              TEXT         NOT NULL,
  body_part         TEXT,
  target_muscle     TEXT,
  equipment         TEXT         NOT NULL DEFAULT 'custom',
  secondary_muscles TEXT[]       NOT NULL DEFAULT '{}',
  description       TEXT,
  mode              VARCHAR(10)  NOT NULL DEFAULT 'reps',
  is_bodyweight     BOOLEAN      NOT NULL DEFAULT FALSE,
  is_per_side       BOOLEAN      NOT NULL DEFAULT FALSE,
  is_cardio         BOOLEAN      NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  deleted_at        TIMESTAMPTZ
);

CREATE OR REPLACE TRIGGER trg_custom_exercises_updated_at
  BEFORE UPDATE ON custom_exercises
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 5. ROUTINES
-- ============================================================
CREATE TABLE IF NOT EXISTS routines (
  id         UUID         PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id    UUID         NOT NULL REFERENCES profiles ON DELETE CASCADE,
  name       TEXT         NOT NULL,
  emoji      TEXT         NOT NULL DEFAULT '🏋️',
  order_idx  INTEGER      NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE OR REPLACE TRIGGER trg_routines_updated_at
  BEFORE UPDATE ON routines
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 6. ROUTINE_EXERCISES
-- ============================================================
CREATE TABLE IF NOT EXISTS routine_exercises (
  id                    UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  routine_id            UUID          NOT NULL REFERENCES routines ON DELETE CASCADE,
  user_id               UUID          NOT NULL REFERENCES profiles ON DELETE CASCADE,
  exercise_id           TEXT          NOT NULL,
  order_idx             INTEGER       NOT NULL DEFAULT 0,
  mode                  VARCHAR(10)   NOT NULL DEFAULT 'reps',
  default_sets          INTEGER       NOT NULL DEFAULT 3,
  default_reps          INTEGER       NOT NULL DEFAULT 10,
  default_weight        NUMERIC(6,2)  NOT NULL DEFAULT 0,
  default_sec           NUMERIC(6,1)  NOT NULL DEFAULT 45,
  default_min           NUMERIC(6,1)  NOT NULL DEFAULT 20,
  default_speed         NUMERIC(5,2)  NOT NULL DEFAULT 8,
  is_bodyweight         BOOLEAN       NOT NULL DEFAULT FALSE,
  is_per_side           BOOLEAN       NOT NULL DEFAULT FALSE,
  superset_group        TEXT,
  progression_policy    VARCHAR(20)   NOT NULL DEFAULT 'off',
  progression_increment NUMERIC(4,2)  NOT NULL DEFAULT 2.5,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  deleted_at            TIMESTAMPTZ
);

CREATE OR REPLACE TRIGGER trg_routine_exercises_updated_at
  BEFORE UPDATE ON routine_exercises
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 7. EXERCISE_WEIGHTS
-- ============================================================
CREATE TABLE IF NOT EXISTS exercise_weights (
  user_id      UUID          NOT NULL REFERENCES profiles ON DELETE CASCADE,
  exercise_id  TEXT          NOT NULL,
  weight       NUMERIC(6,2)  NOT NULL DEFAULT 0,
  logged_date  DATE,
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, exercise_id)
);

CREATE OR REPLACE TRIGGER trg_exercise_weights_updated_at
  BEFORE UPDATE ON exercise_weights
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 8. WORKOUTS
-- ============================================================
CREATE TABLE IF NOT EXISTS workouts (
  id           UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id      UUID          NOT NULL REFERENCES profiles ON DELETE CASCADE,
  routine_id   UUID          REFERENCES routines ON DELETE SET NULL,
  name         TEXT,
  workout_date DATE,
  started_at   TIMESTAMPTZ,
  ended_at     TIMESTAMPTZ,
  bodyweight   NUMERIC(5,2),
  volume       NUMERIC(10,2) NOT NULL DEFAULT 0,
  prs          TEXT[]        NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  deleted_at   TIMESTAMPTZ
);

CREATE OR REPLACE TRIGGER trg_workouts_updated_at
  BEFORE UPDATE ON workouts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 9. WORKOUT_ENTRIES
-- ============================================================
CREATE TABLE IF NOT EXISTS workout_entries (
  id          UUID         PRIMARY KEY DEFAULT uuid_generate_v4(),
  workout_id  UUID         NOT NULL REFERENCES workouts ON DELETE CASCADE,
  user_id     UUID         NOT NULL REFERENCES profiles ON DELETE CASCADE,
  exercise_id TEXT         NOT NULL,
  order_idx   INTEGER      NOT NULL DEFAULT 0,
  top_weight  NUMERIC(6,2),
  target      JSONB,
  plan        JSONB,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  deleted_at  TIMESTAMPTZ
);

CREATE OR REPLACE TRIGGER trg_workout_entries_updated_at
  BEFORE UPDATE ON workout_entries
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 10. WORKOUT_SETS
-- ============================================================
CREATE TABLE IF NOT EXISTS workout_sets (
  id            UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  entry_id      UUID          NOT NULL REFERENCES workout_entries ON DELETE CASCADE,
  user_id       UUID          NOT NULL REFERENCES profiles ON DELETE CASCADE,
  set_idx       INTEGER       NOT NULL DEFAULT 0,
  weight        NUMERIC(6,2)  NOT NULL DEFAULT 0,
  reps          INTEGER       NOT NULL DEFAULT 0,
  sec           NUMERIC(6,1),
  cardio_min    NUMERIC(6,1),
  cardio_speed  NUMERIC(5,2),
  is_done       BOOLEAN       NOT NULL DEFAULT TRUE,
  rir           NUMERIC(3,1),
  rpe           NUMERIC(3,1),
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  deleted_at    TIMESTAMPTZ
);

CREATE OR REPLACE TRIGGER trg_workout_sets_updated_at
  BEFORE UPDATE ON workout_sets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 11. BODYWEIGHT_LOGS
-- ============================================================
CREATE TABLE IF NOT EXISTS bodyweight_logs (
  id         UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id    UUID          NOT NULL REFERENCES profiles ON DELETE CASCADE,
  log_date   DATE          NOT NULL,
  weight     NUMERIC(5,2)  NOT NULL,
  logged_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (user_id, log_date)
);

CREATE OR REPLACE TRIGGER trg_bodyweight_logs_updated_at
  BEFORE UPDATE ON bodyweight_logs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 12. INVITES
-- ============================================================
CREATE TABLE IF NOT EXISTS invites (
  id         UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  code       VARCHAR(32)   NOT NULL UNIQUE,
  note       TEXT          NOT NULL DEFAULT '',
  created_by UUID          REFERENCES profiles ON DELETE SET NULL,
  used_by    UUID          REFERENCES profiles ON DELETE SET NULL,
  used_at    TIMESTAMPTZ,
  is_revoked BOOLEAN       NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

-- ============================================================
-- 13. USER_STATE  (full-blob backup / offline seed)
-- ============================================================
CREATE TABLE IF NOT EXISTS user_state (
  user_id    UUID         PRIMARY KEY REFERENCES profiles ON DELETE CASCADE,
  state_json JSONB        NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE TRIGGER trg_user_state_updated_at
  BEFORE UPDATE ON user_state
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 14. INDEXES  (sync + query performance)
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_workouts_sync
  ON workouts (user_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_workouts_date
  ON workouts (user_id, workout_date DESC);

CREATE INDEX IF NOT EXISTS idx_entries_sync
  ON workout_entries (user_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_sets_sync
  ON workout_sets (user_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_routines_sync
  ON routines (user_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_routex_sync
  ON routine_exercises (user_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_bodyweight_sync
  ON bodyweight_logs (user_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_custex_sync
  ON custom_exercises (user_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_exweights_sync
  ON exercise_weights (user_id, updated_at);

-- ============================================================
-- 15. HANDLE_NEW_USER TRIGGER
--     Auto-provisions profile + user_settings on first sign-in
-- ============================================================
CREATE OR REPLACE FUNCTION handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  INSERT INTO profiles (id, email, name)
    VALUES (
      NEW.id,
      NEW.email,
      COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.email)
    )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO user_settings (user_id)
    VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO user_state (user_id)
    VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

-- Drop and recreate so this file stays idempotent.
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION handle_new_user();

-- ============================================================
-- 16. ROW-LEVEL SECURITY
-- ============================================================

ALTER TABLE profiles          ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_settings     ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_exercises  ENABLE ROW LEVEL SECURITY;
ALTER TABLE routines          ENABLE ROW LEVEL SECURITY;
ALTER TABLE routine_exercises ENABLE ROW LEVEL SECURITY;
ALTER TABLE exercise_weights  ENABLE ROW LEVEL SECURITY;
ALTER TABLE workouts          ENABLE ROW LEVEL SECURITY;
ALTER TABLE workout_entries   ENABLE ROW LEVEL SECURITY;
ALTER TABLE workout_sets      ENABLE ROW LEVEL SECURITY;
ALTER TABLE bodyweight_logs   ENABLE ROW LEVEL SECURITY;
ALTER TABLE invites           ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_state        ENABLE ROW LEVEL SECURITY;

-- ── profiles ────────────────────────────────────────────────
DROP POLICY IF EXISTS "profiles: own read"   ON profiles;
DROP POLICY IF EXISTS "profiles: own write"  ON profiles;
DROP POLICY IF EXISTS "profiles: admin read" ON profiles;

CREATE POLICY "profiles: own read"
  ON profiles FOR SELECT
  USING (auth.uid() = id);

CREATE POLICY "profiles: own write"
  ON profiles FOR UPDATE
  USING (auth.uid() = id);

CREATE POLICY "profiles: admin read"
  ON profiles FOR ALL
  USING (is_admin());

-- ── user_settings ────────────────────────────────────────────
DROP POLICY IF EXISTS "settings: own"        ON user_settings;
DROP POLICY IF EXISTS "settings: admin read" ON user_settings;

CREATE POLICY "settings: own"
  ON user_settings FOR ALL
  USING (auth.uid() = user_id);

CREATE POLICY "settings: admin read"
  ON user_settings FOR SELECT
  USING (is_admin());

-- ── custom_exercises ─────────────────────────────────────────
DROP POLICY IF EXISTS "custex: own"        ON custom_exercises;
DROP POLICY IF EXISTS "custex: admin read" ON custom_exercises;

CREATE POLICY "custex: own"
  ON custom_exercises FOR ALL
  USING (auth.uid() = user_id);

CREATE POLICY "custex: admin read"
  ON custom_exercises FOR SELECT
  USING (is_admin());

-- ── routines ─────────────────────────────────────────────────
DROP POLICY IF EXISTS "routines: own"        ON routines;
DROP POLICY IF EXISTS "routines: admin read" ON routines;

CREATE POLICY "routines: own"
  ON routines FOR ALL
  USING (auth.uid() = user_id);

CREATE POLICY "routines: admin read"
  ON routines FOR SELECT
  USING (is_admin());

-- ── routine_exercises ────────────────────────────────────────
DROP POLICY IF EXISTS "routex: own"        ON routine_exercises;
DROP POLICY IF EXISTS "routex: admin read" ON routine_exercises;

CREATE POLICY "routex: own"
  ON routine_exercises FOR ALL
  USING (auth.uid() = user_id);

CREATE POLICY "routex: admin read"
  ON routine_exercises FOR SELECT
  USING (is_admin());

-- ── exercise_weights ─────────────────────────────────────────
DROP POLICY IF EXISTS "exweights: own"        ON exercise_weights;
DROP POLICY IF EXISTS "exweights: admin read" ON exercise_weights;

CREATE POLICY "exweights: own"
  ON exercise_weights FOR ALL
  USING (auth.uid() = user_id);

CREATE POLICY "exweights: admin read"
  ON exercise_weights FOR SELECT
  USING (is_admin());

-- ── workouts ─────────────────────────────────────────────────
DROP POLICY IF EXISTS "workouts: own"        ON workouts;
DROP POLICY IF EXISTS "workouts: admin read" ON workouts;

CREATE POLICY "workouts: own"
  ON workouts FOR ALL
  USING (auth.uid() = user_id);

CREATE POLICY "workouts: admin read"
  ON workouts FOR SELECT
  USING (is_admin());

-- ── workout_entries ──────────────────────────────────────────
DROP POLICY IF EXISTS "entries: own"        ON workout_entries;
DROP POLICY IF EXISTS "entries: admin read" ON workout_entries;

CREATE POLICY "entries: own"
  ON workout_entries FOR ALL
  USING (auth.uid() = user_id);

CREATE POLICY "entries: admin read"
  ON workout_entries FOR SELECT
  USING (is_admin());

-- ── workout_sets ─────────────────────────────────────────────
DROP POLICY IF EXISTS "sets: own"        ON workout_sets;
DROP POLICY IF EXISTS "sets: admin read" ON workout_sets;

CREATE POLICY "sets: own"
  ON workout_sets FOR ALL
  USING (auth.uid() = user_id);

CREATE POLICY "sets: admin read"
  ON workout_sets FOR SELECT
  USING (is_admin());

-- ── bodyweight_logs ──────────────────────────────────────────
DROP POLICY IF EXISTS "bw: own"        ON bodyweight_logs;
DROP POLICY IF EXISTS "bw: admin read" ON bodyweight_logs;

CREATE POLICY "bw: own"
  ON bodyweight_logs FOR ALL
  USING (auth.uid() = user_id);

CREATE POLICY "bw: admin read"
  ON bodyweight_logs FOR SELECT
  USING (is_admin());

-- ── user_state ───────────────────────────────────────────────
DROP POLICY IF EXISTS "state: own"        ON user_state;
DROP POLICY IF EXISTS "state: admin read" ON user_state;

CREATE POLICY "state: own"
  ON user_state FOR ALL
  USING (auth.uid() = user_id);

CREATE POLICY "state: admin read"
  ON user_state FOR SELECT
  USING (is_admin());

-- ── invites ──────────────────────────────────────────────────
-- Admins have full access; anyone can read a non-revoked, unused invite by code.
DROP POLICY IF EXISTS "invites: admin full"   ON invites;
DROP POLICY IF EXISTS "invites: public valid" ON invites;

CREATE POLICY "invites: admin full"
  ON invites FOR ALL
  USING (is_admin());

CREATE POLICY "invites: public valid"
  ON invites FOR SELECT
  USING (is_revoked = FALSE AND used_by IS NULL);

-- ============================================================
-- END OF MIGRATION
-- ============================================================
