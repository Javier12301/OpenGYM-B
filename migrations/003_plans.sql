-- =============================================================
-- OpenGYM · 003_plans
--
-- Training plans (programs): a named weekly schedule you can switch between without losing
-- the other one. `week` moved inside the plan; routines and per-date overrides stayed global.
--
-- Stored as JSONB on user_settings rather than as a table of its own, because that is exactly
-- how the schedule it replaces is already stored (`week_schedule`, `day_overrides`): a small
-- document owned by one user, never joined against, never queried across accounts. A `plans`
-- table would add two joins to every settings read and buy nothing back.
--
-- `week_schedule` is deliberately kept and still written — it mirrors the ACTIVE plan's week,
-- so anything already reading it (the admin views, older clients, exported backups) keeps
-- working untouched.
--
-- Run once in Supabase SQL Editor. Safe to re-run.
-- =============================================================

ALTER TABLE user_settings
  ADD COLUMN IF NOT EXISTS plans          JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS active_plan_id TEXT;
