-- Reverts 006_mcp.sql: removes the MCP (write path, change log, flags, write secret) and leaves
-- OAuth-client tokens with NO access at all. It does not restore the pre-006 state for them:
-- a token Claude was issued before the rollback stays valid until it expires (access ~1 h,
-- refresh longer), and without these guards it would be a full app session (Codex review 2).
-- App sessions (no client_id) are unaffected either way.
-- Disabling the MCP without losing the log: set mcp_enabled = false instead.
DROP FUNCTION IF EXISTS mcp_write(TEXT, JSONB, BIGINT, UUID, TEXT, JSONB, UUID);
DROP FUNCTION IF EXISTS mcp_write(JSONB, BIGINT, UUID, TEXT, JSONB, UUID);
DROP TABLE IF EXISTS mcp_changes;
DROP TABLE IF EXISTS mcp_config;

-- OAuth tokens: from "own state, read only, with the flag" to nothing.
DROP POLICY IF EXISTS "oauth: own, read only" ON user_state;
DROP POLICY IF EXISTS "oauth: mcp users only" ON user_state;
DROP POLICY IF EXISTS "oauth: none" ON user_state;
CREATE POLICY "oauth: none" ON user_state AS RESTRICTIVE FOR ALL TO authenticated
  USING (oauth_client_id() IS NULL) WITH CHECK (oauth_client_id() IS NULL);

-- Kept on purpose: oauth_client_id(), the "oauth: none" policies on the other tables, the
-- user_state guard trigger and 006's push_state. The last two refuse an OAuth token unless
-- mcp_write set its flag, and mcp_write is gone, so they now refuse it always.
DROP FUNCTION IF EXISTS mcp_allowed();
DROP TABLE IF EXISTS user_flags;

-- Full removal, ONLY after the OAuth server is disabled in the dashboard and every token it
-- issued has expired (or its sessions were revoked):
--   DROP TRIGGER IF EXISTS trg_user_state_oauth_guard ON user_state;
--   DROP FUNCTION IF EXISTS user_state_oauth_guard();
--   DROP POLICY "oauth: none" ON user_state;   -- and on each table 006 listed
--   push_state as in migrations/005_sync_v2.sql
--   DROP FUNCTION oauth_client_id();
