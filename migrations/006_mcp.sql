-- 006: the MCP server (Fase 5). Additive; down script in migrations/down/006_mcp.down.sql.
--
-- Claude reaches a user's data through Supabase Auth's OAuth 2.1 server: the user approves the
-- client once, and every MCP request then carries an ordinary user JWT that also names the OAuth
-- client in its `client_id` claim. That token would open the whole REST API to the client, so this
-- migration narrows what a token WITH a client_id can do, in the database, for every writer:
--   * nothing at all unless an admin turned on user_flags.mcp_enabled for that user;
--   * read its own user_state, and write it only through mcp_write -> push_state (CAS on rev);
--   * no other table (profiles, the legacy normalised tables, invites...).
-- Tokens without a client_id (the app's own sessions) are not affected by anything here.
--
--   user_flags     per-user switches, written by admins only. mcp_enabled = false cuts the MCP off.
--   mcp_changes    one row per MCP write: what it touched before and after, for audit and undo.
--   mcp_write()    push_state + the audit row in one transaction.

-- ── Who is calling ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION oauth_client_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = public
AS $$ SELECT NULLIF(auth.jwt() ->> 'client_id', '') $$;

-- ── Flags ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS user_flags (
  user_id     UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  mcp_enabled BOOLEAN     NOT NULL DEFAULT FALSE,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE user_flags ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "user_flags: own read"  ON user_flags;
DROP POLICY IF EXISTS "user_flags: admin all" ON user_flags;
CREATE POLICY "user_flags: own read"  ON user_flags FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "user_flags: admin all" ON user_flags FOR ALL    TO authenticated USING (is_admin()) WITH CHECK (is_admin());
REVOKE ALL ON user_flags FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_flags TO authenticated;

-- SECURITY DEFINER so policies on other tables can ask without granting reads on user_flags.
CREATE OR REPLACE FUNCTION mcp_allowed()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM user_flags WHERE user_id = auth.uid() AND mcp_enabled) $$;
REVOKE EXECUTE ON FUNCTION mcp_allowed() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION mcp_allowed() TO authenticated;

-- ── OAuth tokens: user_state only, and only with the flag ─────
-- RESTRICTIVE: ANDed with the existing "own" policies, so it can only take access away.
DROP POLICY IF EXISTS "oauth: mcp users only" ON user_state;
CREATE POLICY "oauth: mcp users only" ON user_state AS RESTRICTIVE FOR ALL TO authenticated
  USING (oauth_client_id() IS NULL OR mcp_allowed())
  WITH CHECK (oauth_client_id() IS NULL OR mcp_allowed());

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['profiles', 'user_settings', 'routines', 'routine_exercises', 'workouts',
                           'workout_entries', 'workout_sets', 'bodyweight_logs', 'exercise_weights',
                           'custom_exercises', 'invites', 'sync_requests']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS "oauth: none" ON %I', t);
      EXECUTE format('CREATE POLICY "oauth: none" ON %I AS RESTRICTIVE FOR ALL TO authenticated '
                     'USING (oauth_client_id() IS NULL) WITH CHECK (oauth_client_id() IS NULL)', t);
    END IF;
  END LOOP;
END $$;

-- An OAuth token writes user_state only through mcp_write (-> push_state): a direct PATCH would
-- bypass the CAS that keeps the phone's edits from being overwritten, and calling push_state
-- itself would skip the audit row that makes the change reviewable and undoable.
CREATE OR REPLACE FUNCTION user_state_oauth_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF oauth_client_id() IS NOT NULL THEN
    IF NOT mcp_allowed() THEN
      RAISE EXCEPTION 'mcp not enabled for this account' USING ERRCODE = '42501';
    END IF;
    -- Both flags are transaction-local and set only inside these functions; PostgREST runs each
    -- request in its own transaction and exposes no way to set them.
    IF COALESCE(current_setting('opengym.push_state', true), '') <> 'on'
       OR COALESCE(current_setting('opengym.mcp_write', true), '') <> 'on' THEN
      RAISE EXCEPTION 'oauth clients write through mcp_write only' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_user_state_oauth_guard ON user_state;
CREATE TRIGGER trg_user_state_oauth_guard
  BEFORE INSERT OR UPDATE ON user_state
  FOR EACH ROW EXECUTE FUNCTION user_state_oauth_guard();
REVOKE EXECUTE ON FUNCTION user_state_oauth_guard() FROM PUBLIC, anon, authenticated;

-- ── Audit + undo ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS mcp_changes (
  id          BIGSERIAL PRIMARY KEY,
  user_id     UUID        NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id  UUID        NOT NULL,
  client_id   TEXT,
  tool        TEXT        NOT NULL,
  change      JSONB       NOT NULL,        -- { routineIds, planId, before, after } (lib/mcp-tools.js)
  rev         BIGINT      NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  undone_at   TIMESTAMPTZ,
  UNIQUE (user_id, request_id)
);
ALTER TABLE mcp_changes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "mcp_changes: own read"   ON mcp_changes;
DROP POLICY IF EXISTS "mcp_changes: own insert" ON mcp_changes;
DROP POLICY IF EXISTS "mcp_changes: own undo"   ON mcp_changes;
CREATE POLICY "mcp_changes: own read"   ON mcp_changes FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "mcp_changes: own insert" ON mcp_changes FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid() AND mcp_allowed());
CREATE POLICY "mcp_changes: own undo"   ON mcp_changes FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND mcp_allowed()) WITH CHECK (user_id = auth.uid());
REVOKE ALL ON mcp_changes FROM PUBLIC, anon;
GRANT SELECT, INSERT ON mcp_changes TO authenticated;
GRANT UPDATE (undone_at) ON mcp_changes TO authenticated;
GRANT USAGE ON SEQUENCE mcp_changes_id_seq TO authenticated;

-- ── The MCP write path ────────────────────────────────────────
-- push_state (CAS on rev, idempotent per request_id) and the audit row commit together, or not at
-- all. SECURITY INVOKER: every statement runs as the caller, under RLS and the policies above.
-- p_change NULL = nothing to record (an update that changed nothing still goes through CAS).
-- p_undo_of marks the change this write reverts.
CREATE OR REPLACE FUNCTION mcp_write(p_state JSONB, p_base_rev BIGINT, p_request_id UUID, p_tool TEXT,
                                     p_change JSONB DEFAULT NULL, p_undo_of UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  r JSONB;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;
  IF NOT mcp_allowed() THEN
    RETURN jsonb_build_object('status', 'mcp_disabled');
  END IF;
  PERFORM set_config('opengym.mcp_write', 'on', true);
  r := push_state(p_state, p_base_rev, p_request_id, auth.uid());
  IF r ->> 'status' = 'ok' AND NOT COALESCE((r ->> 'replayed')::boolean, false) THEN
    IF p_change IS NOT NULL THEN
      INSERT INTO mcp_changes (request_id, client_id, tool, change, rev)
      VALUES (p_request_id, oauth_client_id(), p_tool, p_change, (r ->> 'rev')::bigint)
      ON CONFLICT (user_id, request_id) DO NOTHING;
    END IF;
    IF p_undo_of IS NOT NULL THEN
      UPDATE mcp_changes SET undone_at = now()
       WHERE user_id = auth.uid() AND request_id = p_undo_of AND undone_at IS NULL;
    END IF;
  END IF;
  RETURN r;
END;
$$;
REVOKE EXECUTE ON FUNCTION mcp_write(JSONB, BIGINT, UUID, TEXT, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION mcp_write(JSONB, BIGINT, UUID, TEXT, JSONB, UUID) TO authenticated;
