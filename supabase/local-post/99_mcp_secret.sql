-- LOCAL TEST STACK ONLY (loaded after migrations/ by supabase/config.toml [db.seed]).
-- The mcp_write secret of the local stack; supabase/functions/.env carries the same value as
-- MCP_WRITE_SECRET. Production gets its own random value, never this one.
INSERT INTO mcp_config (key, value) VALUES ('write_secret', 'local-only-mcp-write-secret-not-for-production-0001')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
