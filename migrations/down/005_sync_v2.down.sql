-- Rollback of 005_sync_v2.sql. v1 clients ignore rev/protocol, so dropping them is only needed
-- to return to the exact previous schema. Do this only together with going back to a v1 app:
-- once the columns are gone, v2 clients cannot sync.
DROP FUNCTION IF EXISTS push_state(JSONB, BIGINT, UUID, UUID);
DROP FUNCTION IF EXISTS push_state(JSONB, BIGINT, UUID);
DROP TRIGGER IF EXISTS trg_user_state_versioning ON user_state;
DROP FUNCTION IF EXISTS user_state_versioning();
DROP TABLE IF EXISTS sync_requests;
ALTER TABLE user_state DROP COLUMN IF EXISTS protocol;
ALTER TABLE user_state DROP COLUMN IF EXISTS rev;
GRANT DELETE ON user_state TO authenticated;
