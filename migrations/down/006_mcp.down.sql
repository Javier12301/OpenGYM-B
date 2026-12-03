-- Reverts 006_mcp.sql. Run only to remove the MCP entirely: it drops the audit log (mcp_changes)
-- and the per-user flags. user_state, push_state and every app path are untouched by 006, so
-- nothing else needs restoring. Disabling the MCP without losing the log: set mcp_enabled = false.
DROP FUNCTION IF EXISTS mcp_write(JSONB, BIGINT, UUID, TEXT, JSONB, UUID);
DROP TRIGGER IF EXISTS trg_user_state_oauth_guard ON user_state;
DROP FUNCTION IF EXISTS user_state_oauth_guard();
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
DROP TABLE IF EXISTS mcp_changes;
DROP FUNCTION IF EXISTS mcp_allowed();
DROP TABLE IF EXISTS user_flags;
DROP FUNCTION IF EXISTS oauth_client_id();
