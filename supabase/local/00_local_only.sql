-- LOCAL TEST STACK ONLY (loaded first by supabase/config.toml [db.seed]).
-- migrations/001 defines SQL functions (is_admin) that reference tables created further down the
-- same file, which a fresh Postgres rejects while it validates function bodies. Validation is
-- turned off for the local database so the repo's migrations can be applied unmodified.
ALTER DATABASE postgres SET check_function_bodies = off;
SET check_function_bodies = off;
