-- ============================================================
-- 004 · Security hardening (privilege escalation fix)
-- ============================================================
-- Found 2026-12-01 and reproduced on the local stack: the "profiles: own write" policy lets a
-- signed-in user UPDATE every column of their own profile row through PostgREST with the public
-- anon key -- including `role`. A user could set role = 'admin', after which every
-- "...: admin read" policy hands them all other users' data (user_state included) and the admin
-- policy on profiles lets them disable other accounts.
--
-- The app never updates its own profile (only Admin.jsx toggles is_disabled on other users), so:
--   1. the self-update policy is dropped;
--   2. a trigger rejects any change to role / is_disabled / id / email made by a signed-in
--      non-admin, as a second line of defence should a permissive policy ever come back;
--   3. SECURITY DEFINER functions get a fixed search_path (without it they resolve tables via the
--      caller's search_path, which both breaks sign-up from the auth service and is a known
--      hijacking vector).
-- Requests without a user (SQL editor, service role) are not affected.
--
-- Idempotent; safe to run more than once. Rollback: migrations/down/004_security_hardening.down.sql
-- ============================================================

DROP POLICY IF EXISTS "profiles: own write" ON profiles;

CREATE OR REPLACE FUNCTION guard_profile_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT is_admin() AND (
       NEW.id          IS DISTINCT FROM OLD.id
    OR NEW.email       IS DISTINCT FROM OLD.email
    OR NEW.role        IS DISTINCT FROM OLD.role
    OR NEW.is_disabled IS DISTINCT FROM OLD.is_disabled
    OR NEW.deleted_at  IS DISTINCT FROM OLD.deleted_at
  ) THEN
    RAISE EXCEPTION 'not allowed to change privileged profile fields'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_guard_privileged ON profiles;
CREATE TRIGGER trg_profiles_guard_privileged
  BEFORE UPDATE ON profiles
  FOR EACH ROW EXECUTE FUNCTION guard_profile_privileged_columns();

ALTER FUNCTION public.is_admin()        SET search_path = public;
ALTER FUNCTION public.handle_new_user() SET search_path = public;
-- Same fix for the remaining helpers flagged by the Supabase security advisor.
ALTER FUNCTION public.epoch_ms_to_ts(bigint) SET search_path = public;
ALTER FUNCTION public.set_updated_at()       SET search_path = public;

-- handle_new_user only runs as the auth.users trigger and triggers don't need EXECUTE. PostgREST
-- already hides trigger functions, so this is hygiene for the
-- security advisor, not a live hole. is_admin stays callable on purpose: the RLS policies evaluate
-- it as the requesting role, and it only tells a caller about themselves.
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.guard_profile_privileged_columns() FROM PUBLIC, anon, authenticated;
