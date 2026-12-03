-- 006: the MCP server (Fase 5). Additive; down script in migrations/down/006_mcp.down.sql.
--
-- Claude reaches a user's data through Supabase Auth's OAuth 2.1 server: the user approves the
-- client once, and every MCP request then carries an ordinary user JWT that also names the OAuth
-- client in its `client_id` claim. That token would open the whole REST API to the client, so this
-- migration narrows what a token WITH a client_id can do, in the database, whoever holds it:
--   * read its OWN user_state and its own MCP change log, only while user_flags.mcp_enabled is on;
--   * write nothing directly: not user_state, not push_state, not the change log, not the flags,
--     not any other table (profiles, the legacy normalised tables, invites...).
-- Writes go through mcp_write, which also demands a server secret only the `mcp` Edge Function
-- holds (mcp_config). So the token alone, taken out of Claude and used against the REST API, can
-- read the user's own data and nothing more; the writes it can cause are the MCP tools' writes.
-- Tokens without a client_id (the app's own sessions) are not affected by anything here.
--
--   user_flags     per-user switches, written by admins (app sessions only). mcp_enabled = false
--                  cuts the MCP off, also for tokens already issued.
--   mcp_config     server-side settings no client role can read (the write secret).
--   mcp_changes    one row per MCP write: what it touched before and after, for audit and undo.
--                  Written only by mcp_write.
--   mcp_write()    secret + flag check, push_state (CAS on rev) and the audit row, one transaction.
--   push_state()   redefined with one added check: OAuth tokens only via mcp_write.
--
-- Setup after applying (operator, once): INSERT INTO mcp_config VALUES ('write_secret', '<random>');
-- and the same value as the Edge Function secret MCP_WRITE_SECRET.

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
-- An admin's OAuth token is still an admin's JWT: flags are managed from app sessions only.
CREATE POLICY "user_flags: admin all" ON user_flags FOR ALL TO authenticated
  USING (is_admin() AND oauth_client_id() IS NULL) WITH CHECK (is_admin() AND oauth_client_id() IS NULL);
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

-- ── Server-only settings ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS mcp_config (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
ALTER TABLE mcp_config ENABLE ROW LEVEL SECURITY;   -- and no policy: no client role sees a row
REVOKE ALL ON mcp_config FROM PUBLIC, anon, authenticated;

-- ── OAuth tokens: own user_state, read only, with the flag ────
-- RESTRICTIVE: ANDed with the existing policies, so it can only take access away. The own-row
-- condition matters for admins: "state: admin read" would otherwise hand their token every user.
DROP POLICY IF EXISTS "oauth: mcp users only" ON user_state;
DROP POLICY IF EXISTS "oauth: own, read only" ON user_state;
DROP POLICY IF EXISTS "oauth: none" ON user_state;            -- left by the down script
CREATE POLICY "oauth: own, read only" ON user_state AS RESTRICTIVE FOR ALL TO authenticated
  USING (oauth_client_id() IS NULL OR (user_id = auth.uid() AND mcp_allowed()))
  WITH CHECK (oauth_client_id() IS NULL);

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

-- user_state is written by push_state as its owner (RLS does not apply there), so the rule is also
-- a trigger: an OAuth token's write must come from inside mcp_write.
CREATE OR REPLACE FUNCTION user_state_oauth_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF oauth_client_id() IS NOT NULL THEN
    -- Transaction-local flags set only inside mcp_write/push_state; PostgREST runs each request
    -- in its own transaction and exposes no way to set them.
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
  user_id     UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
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
CREATE POLICY "mcp_changes: own read" ON mcp_changes FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND (oauth_client_id() IS NULL OR mcp_allowed()));
-- Read only for clients: a row here is what undo_change trusts, so only mcp_write writes them.
REVOKE ALL ON mcp_changes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON mcp_changes TO authenticated;

-- ── push_state: unchanged from 005 except the OAuth check ─────
CREATE OR REPLACE FUNCTION push_state(p_state JSONB, p_base_rev BIGINT, p_request_id UUID, p_user UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  uid   UUID := auth.uid();
  v_rev BIGINT;
  cur   RECORD;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;
  -- 006: an OAuth-client token (Claude) reaches push_state only through mcp_write. Checked before
  -- any return: the conflict branch hands back the whole state, past RLS.
  IF oauth_client_id() IS NOT NULL AND COALESCE(current_setting('opengym.mcp_write', true), '') <> 'on' THEN
    RAISE EXCEPTION 'oauth clients write through mcp_write only' USING ERRCODE = '42501';
  END IF;
  IF p_user IS DISTINCT FROM uid THEN
    RETURN jsonb_build_object('status', 'wrong_user');
  END IF;
  IF p_state IS NULL OR jsonb_typeof(p_state) <> 'object' THEN
    RAISE EXCEPTION 'state must be a JSON object' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('opengym.push_state', 'on', true);

  SELECT result_rev INTO v_rev FROM sync_requests WHERE user_id = uid AND request_id = p_request_id;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'ok', 'rev', v_rev, 'replayed', true);
  END IF;

  -- The compare-and-set: a single statement, so two concurrent pushes from the same base can
  -- never both win (the second re-checks rev after the first commits and matches no row).
  UPDATE user_state
     SET state_json = p_state, rev = rev + 1, protocol = 2
   WHERE user_id = uid AND rev = p_base_rev
  RETURNING rev INTO v_rev;

  IF v_rev IS NULL AND p_base_rev = 0 THEN
    INSERT INTO user_state (user_id, state_json, rev, protocol)
    VALUES (uid, p_state, 1, 2)
    ON CONFLICT (user_id) DO NOTHING
    RETURNING rev INTO v_rev;
  END IF;

  IF v_rev IS NULL THEN
    -- Lost the race. If it was this same request committing in parallel, report that instead.
    SELECT result_rev INTO v_rev FROM sync_requests WHERE user_id = uid AND request_id = p_request_id;
    IF FOUND THEN
      RETURN jsonb_build_object('status', 'ok', 'rev', v_rev, 'replayed', true);
    END IF;
    SELECT state_json, rev INTO cur FROM user_state WHERE user_id = uid;
    RETURN jsonb_build_object('status', 'conflict', 'rev', COALESCE(cur.rev, 0),
                              'state', COALESCE(cur.state_json, '{}'::jsonb));
  END IF;

  INSERT INTO sync_requests (user_id, request_id, result_rev) VALUES (uid, p_request_id, v_rev);
  DELETE FROM sync_requests WHERE user_id = uid AND created_at < NOW() - INTERVAL '7 days';
  RETURN jsonb_build_object('status', 'ok', 'rev', v_rev);
END;
$$;

REVOKE EXECUTE ON FUNCTION push_state(JSONB, BIGINT, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION push_state(JSONB, BIGINT, UUID, UUID) TO authenticated;

-- ── The MCP write path ────────────────────────────────────────
-- SECURITY DEFINER to write mcp_changes (closed to clients) and read mcp_config; every statement
-- is pinned to auth.uid(), the caller's own account. Refuses unless the caller presents the
-- server secret and has the flag on. Never removes a workout, whatever state it is handed: the
-- MCP's tools do not touch workouts, so a write that loses one is a bug, refused here.
-- p_change NULL = nothing to record; p_undo_of marks the change this write reverts.
DROP FUNCTION IF EXISTS mcp_write(JSONB, BIGINT, UUID, TEXT, JSONB, UUID);
CREATE OR REPLACE FUNCTION mcp_write(p_secret TEXT, p_state JSONB, p_base_rev BIGINT, p_request_id UUID,
                                     p_tool TEXT, p_change JSONB DEFAULT NULL, p_undo_of UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  uid    UUID := auth.uid();
  secret  TEXT;
  cur     JSONB;
  cur_rev BIGINT;
  v_rev   BIGINT;
  r       JSONB;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;
  SELECT value INTO secret FROM mcp_config WHERE key = 'write_secret';
  IF secret IS NULL OR length(secret) < 32 OR p_secret IS DISTINCT FROM secret THEN
    RAISE EXCEPTION 'mcp_write is for the MCP server only' USING ERRCODE = '42501';
  END IF;
  IF NOT mcp_allowed() THEN
    RETURN jsonb_build_object('status', 'mcp_disabled');
  END IF;
  IF p_state IS NULL OR jsonb_typeof(p_state) <> 'object' THEN
    RAISE EXCEPTION 'state must be a JSON object' USING ERRCODE = '22023';
  END IF;

  -- Order matters (Codex review 2): a repeat of an applied request is answered as push_state would,
  -- and a write built on an old rev is a conflict the server retries, before the workout check
  -- judges a document against a state it was not built from.
  SELECT result_rev INTO v_rev FROM sync_requests WHERE user_id = uid AND request_id = p_request_id;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'ok', 'rev', v_rev, 'replayed', true);
  END IF;
  -- Row lock: the rev and state checked here are the ones push_state's CAS then replaces.
  SELECT state_json, rev INTO cur, cur_rev FROM user_state WHERE user_id = uid FOR UPDATE;
  IF COALESCE(cur_rev, 0) <> p_base_rev THEN
    RETURN jsonb_build_object('status', 'conflict', 'rev', COALESCE(cur_rev, 0));
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(cur -> 'workouts', '[]'::jsonb)) w
     WHERE NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(COALESCE(p_state -> 'workouts', '[]'::jsonb)) n
        WHERE n ->> 'id' = w ->> 'id')
  ) THEN
    RAISE EXCEPTION 'an MCP write may not remove workouts' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('opengym.mcp_write', 'on', true);
  r := push_state(p_state, p_base_rev, p_request_id, uid);
  IF r ->> 'status' = 'conflict' THEN
    -- The caller reloads; it never needs the state in the reply.
    RETURN jsonb_build_object('status', 'conflict', 'rev', r -> 'rev');
  END IF;
  IF r ->> 'status' = 'ok' AND NOT COALESCE((r ->> 'replayed')::boolean, false) THEN
    IF p_change IS NOT NULL THEN
      INSERT INTO mcp_changes (user_id, request_id, client_id, tool, change, rev)
      VALUES (uid, p_request_id, oauth_client_id(), p_tool, p_change, (r ->> 'rev')::bigint)
      ON CONFLICT (user_id, request_id) DO NOTHING;
    END IF;
    IF p_undo_of IS NOT NULL THEN
      UPDATE mcp_changes SET undone_at = now()
       WHERE user_id = uid AND request_id = p_undo_of AND undone_at IS NULL;
    END IF;
  END IF;
  RETURN r;
END;
$$;
REVOKE EXECUTE ON FUNCTION mcp_write(TEXT, JSONB, BIGINT, UUID, TEXT, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION mcp_write(TEXT, JSONB, BIGINT, UUID, TEXT, JSONB, UUID) TO authenticated;
