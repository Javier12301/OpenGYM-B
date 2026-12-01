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
