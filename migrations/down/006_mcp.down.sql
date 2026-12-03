-- Reverts 006_mcp.sql. Run only to remove the MCP entirely: it drops the audit log (mcp_changes),
-- the per-user flags and the write secret, and puts push_state back exactly as 005 defined it.
-- Disabling the MCP without losing the log: set mcp_enabled = false.
DROP FUNCTION IF EXISTS mcp_write(TEXT, JSONB, BIGINT, UUID, TEXT, JSONB, UUID);
DROP FUNCTION IF EXISTS mcp_write(JSONB, BIGINT, UUID, TEXT, JSONB, UUID);
DROP TRIGGER IF EXISTS trg_user_state_oauth_guard ON user_state;
DROP FUNCTION IF EXISTS user_state_oauth_guard();
DROP POLICY IF EXISTS "oauth: own, read only" ON user_state;
DROP POLICY IF EXISTS "oauth: mcp users only" ON user_state;
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['profiles', 'user_settings', 'routines', 'routine_exercises', 'workouts',
                           'workout_entries', 'workout_sets', 'bodyweight_logs', 'exercise_weights',
                           'custom_exercises', 'invites', 'sync_requests']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS "oauth: none" ON %I', t);
    END IF;
  END LOOP;
END $$;

-- push_state as in 005 (before oauth_client_id() goes away: 006's version calls it).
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

DROP TABLE IF EXISTS mcp_changes;
DROP TABLE IF EXISTS mcp_config;
DROP FUNCTION IF EXISTS mcp_allowed();
DROP TABLE IF EXISTS user_flags;
DROP FUNCTION IF EXISTS oauth_client_id();
