-- Rollback of 004_security_hardening.sql. Restores the previous (vulnerable) state; only use it
-- to undo a deployment that broke something, and re-apply 004 as soon as possible.
DROP TRIGGER IF EXISTS trg_profiles_guard_privileged ON profiles;
DROP FUNCTION IF EXISTS guard_profile_privileged_columns();

DROP POLICY IF EXISTS "profiles: own write" ON profiles;
CREATE POLICY "profiles: own write"
  ON profiles FOR UPDATE
  USING (auth.uid() = id);

ALTER FUNCTION public.is_admin()        RESET search_path;
ALTER FUNCTION public.handle_new_user() RESET search_path;
ALTER FUNCTION public.epoch_ms_to_ts(bigint) RESET search_path;
ALTER FUNCTION public.set_updated_at()       RESET search_path;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_profile_privileged_columns() TO PUBLIC, anon, authenticated;  -- no-op if the function was already dropped above
