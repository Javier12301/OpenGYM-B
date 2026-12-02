-- ============================================================
-- 005 · Sync v2: compare-and-set on user_state, idempotent pushes, safe legacy transition
-- ============================================================
-- Additive only. Old APKs and the deployed Edge Functions keep working on accounts that no v2
-- client has touched (protocol = 1).
--
--   user_state.rev       revision; every accepted write bumps it. v2 clients push against the
--                        rev they last saw and lose (conflict) if anything else wrote meanwhile.
--   user_state.protocol  1 until a v2 client writes, then 2 for good.
--   push_state()         the only way a v2 client writes: one UPDATE ... WHERE rev = base.
--                        Also the only writer of rev/protocol: a direct PATCH or INSERT that
--                        sets them is refused, so nobody can skip the compare-and-set.
--   sync_requests        request ids already applied, so a retried push is not applied twice.
--                        Written only by push_state; clients have no access to it.
--   DELETE on user_state is not granted to clients (it would reset rev/protocol); account
--   deletion still cascades from auth.users.
--
-- The legacy rules live in a trigger, not in the Edge Function, so they hold for every writer
-- (including Edge Function versions already deployed):
--   * protocol 1: a write that changes state_json without touching rev gets rev + 1, so a v2
--     client that read the old rev sees the legacy write as a conflict instead of erasing it.
--   * protocol 2: such a write is refused (SQLSTATE OG409 'upgrade_required'). The old app keeps
--     its unsent data on the device; nothing on the server is overwritten.
--
-- Idempotent. Rollback: migrations/down/005_sync_v2.down.sql
-- ============================================================

ALTER TABLE user_state ADD COLUMN IF NOT EXISTS rev      BIGINT   NOT NULL DEFAULT 0;
ALTER TABLE user_state ADD COLUMN IF NOT EXISTS protocol SMALLINT NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS sync_requests (
  user_id    UUID        NOT NULL REFERENCES profiles ON DELETE CASCADE,
  request_id UUID        NOT NULL,
  result_rev BIGINT      NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, request_id)
);
ALTER TABLE sync_requests ENABLE ROW LEVEL SECURITY;
-- No policy and no grants: a client that could write here could mark a push as already applied.
DROP POLICY IF EXISTS "sync_requests: own" ON sync_requests;
REVOKE ALL ON sync_requests FROM PUBLIC, anon, authenticated;

REVOKE DELETE ON user_state FROM PUBLIC, anon, authenticated;

-- ── Legacy writers ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION user_state_versioning()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  -- Set (transaction-local) by push_state only; PostgREST gives clients no way to set it.
  via_push BOOLEAN := COALESCE(current_setting('opengym.push_state', true), '') = 'on';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT via_push THEN
      -- A legacy upsert creating the row: protocol 1, and real content counts as revision 1.
      NEW.protocol := 1;
      NEW.rev := CASE WHEN NEW.state_json IS DISTINCT FROM '{}'::jsonb THEN 1 ELSE 0 END;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.protocol < OLD.protocol OR NEW.rev < OLD.rev THEN
    RAISE EXCEPTION 'sync revision cannot go backwards' USING ERRCODE = 'OG409';
  END IF;
  IF NOT via_push AND (NEW.rev <> OLD.rev OR NEW.protocol <> OLD.protocol) THEN
    RAISE EXCEPTION 'rev and protocol are set by push_state only' USING ERRCODE = 'OG409';
  END IF;

  IF NEW.rev = OLD.rev AND NEW.state_json IS DISTINCT FROM OLD.state_json THEN
    IF OLD.protocol >= 2 THEN
      RAISE EXCEPTION 'upgrade_required' USING ERRCODE = 'OG409',
        HINT = 'This account syncs with protocol 2; update the app.';
    END IF;
    NEW.rev := OLD.rev + 1;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_state_versioning ON user_state;
CREATE TRIGGER trg_user_state_versioning
  BEFORE INSERT OR UPDATE ON user_state
  FOR EACH ROW EXECUTE FUNCTION user_state_versioning();
REVOKE EXECUTE ON FUNCTION user_state_versioning() FROM PUBLIC, anon, authenticated;

-- ── v2 write path ─────────────────────────────────────────────
-- Returns {status:'ok', rev}, {status:'conflict', rev, state} or {status:'wrong_user'}.
-- SECURITY DEFINER so it can write sync_requests (closed to clients) and rev/protocol; every
-- statement is pinned to auth.uid(), the caller's own row. p_user is the account the client
-- believes it is syncing: if the session now belongs to someone else, nothing is written.
DROP FUNCTION IF EXISTS push_state(JSONB, BIGINT, UUID);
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
