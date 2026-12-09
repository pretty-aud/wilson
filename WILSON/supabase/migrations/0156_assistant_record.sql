-- =============================================================================
-- 0156_assistant_record.sql: the assistant's record, and the marks the
-- database sees on a request.
--
-- 1. public.assistant_record: one row per thing the assistant did (a turn,
--    an undo, later a Slack post or a refusal), written by the server only,
--    holding NO content: who asked, from where, which classes of data were
--    read, which item ids, how many files and bytes, the model, the tokens,
--    which key paid, which tools ran. Never a message, a reply, a file name
--    or a figure. Admins of the company read it (in the Admin terminal, a
--    later screen). No member's own session can write it.
--
--    It has NO foreign key to the company or to anyone: an audit row must
--    not be a child of the thing it audits, so it outlives a deleted company
--    or person. Kept at least a year; its deletion rule comes later.
--
-- 2. public.assistant_request_marks(): what this request is marked as, as
--    the history stamp reads it: the settings wilson.surface and
--    wilson.turn_id when either is set (a direct connection), else the
--    request headers x-wilson-surface and x-wilson-turn (the database API).
--    The assistant asks it once before a turn's first write and writes
--    nothing if its marks do not arrive. It reveals nothing but the
--    caller's own request.
--
-- Additive only: a new table, a new function. Nothing existing changes, so
-- no existing table is locked. Re-runnable.
-- =============================================================================

-- ── 1. The record ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.assistant_record (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- No foreign keys, on purpose (see the header).
  workspace_id       UUID NOT NULL,
  actor_user_id      UUID,
  kind               TEXT NOT NULL CHECK (kind IN ('turn', 'undo', 'slack_post', 'refusal')),
  surface            TEXT NOT NULL CHECK (surface IN ('app', 'slack_dm', 'slack_channel', 'slack_leads', 'scheduled')),
  channel_id         TEXT CHECK (channel_id IS NULL OR channel_id ~ '^[A-Z0-9]{1,40}$'),
  turn_id            UUID,
  state              TEXT NOT NULL DEFAULT 'started' CHECK (state IN ('started', 'done', 'failed')),
  reason             TEXT CHECK (reason IS NULL OR reason ~ '^[a-z_]{1,64}$'),
  classes            TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(classes) <= 16),
  item_ids           UUID[] NOT NULL DEFAULT '{}' CHECK (cardinality(item_ids) <= 500),
  tools              TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(tools) <= 1000),
  file_count         INTEGER NOT NULL DEFAULT 0 CHECK (file_count BETWEEN 0 AND 100),
  file_bytes         BIGINT NOT NULL DEFAULT 0 CHECK (file_bytes >= 0),
  model              TEXT CHECK (model IS NULL OR model ~ '^[a-z0-9.-]{1,100}$'),
  key_source         TEXT CHECK (key_source IS NULL OR key_source IN ('workspace', 'platform')),
  input_tokens       INTEGER CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens      INTEGER CHECK (output_tokens IS NULL OR output_tokens >= 0),
  cache_read_tokens  INTEGER CHECK (cache_read_tokens IS NULL OR cache_read_tokens >= 0),
  cache_write_tokens INTEGER CHECK (cache_write_tokens IS NULL OR cache_write_tokens >= 0),
  money              BOOLEAN,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.assistant_record IS
  '0156: what the assistant did, with no content (no message, reply, file name or figure). Written by the server only; read by live admins of the company. No foreign keys: it outlives what it records.';

CREATE INDEX IF NOT EXISTS assistant_record_workspace_created_idx
  ON public.assistant_record (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS assistant_record_turn_idx
  ON public.assistant_record (turn_id) WHERE turn_id IS NOT NULL;

ALTER TABLE public.assistant_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistant_record FORCE ROW LEVEL SECURITY;

-- Members read nothing but what a live admin of the company may read; no
-- client role writes at all. The server (service role) writes.
REVOKE ALL ON public.assistant_record FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.assistant_record TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.assistant_record TO service_role;

DROP POLICY IF EXISTS assistant_record_select ON public.assistant_record;
CREATE POLICY assistant_record_select ON public.assistant_record
  FOR SELECT TO authenticated
  USING (workspace_id = public.current_workspace_id()
         AND public.is_live_workspace_admin(workspace_id));

-- The service role bypasses row security; it needs no policy of its own.

-- ── 2. The marks on a request ─────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.assistant_request_marks()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_surface TEXT := NULLIF(current_setting('wilson.surface', true), '');
  v_turn    TEXT := NULLIF(current_setting('wilson.turn_id', true), '');
  v_headers JSONB;
BEGIN
  -- The settings win when either is set; the headers count only when both are empty.
  IF v_surface IS NULL AND v_turn IS NULL THEN
    BEGIN
      v_headers := NULLIF(current_setting('request.headers', true), '')::jsonb;
    EXCEPTION WHEN OTHERS THEN
      v_headers := NULL;
    END;
    v_surface := v_headers ->> 'x-wilson-surface';
    v_turn    := v_headers ->> 'x-wilson-turn';
  END IF;
  RETURN jsonb_build_object('surface', v_surface, 'turn', v_turn, 'uid', auth.uid());
END;
$$;

COMMENT ON FUNCTION public.assistant_request_marks() IS
  '0156: the surface and turn marks this request carries, as the history stamp reads them (settings first, else request headers), and the caller. The assistant checks them before a turn''s first write.';

REVOKE ALL ON FUNCTION public.assistant_request_marks() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assistant_request_marks() TO authenticated, service_role;

-- ── 3. Post-conditions ────────────────────────────────────────────────────────

DO $post$
DECLARE
  v_rls  BOOLEAN;
  v_force BOOLEAN;
  v_fk   INTEGER;
BEGIN
  SELECT relrowsecurity, relforcerowsecurity INTO v_rls, v_force
    FROM pg_class WHERE oid = 'public.assistant_record'::regclass;
  IF NOT (v_rls AND v_force) THEN
    RAISE EXCEPTION '0156: assistant_record must have row security enabled and forced';
  END IF;
  SELECT count(*) INTO v_fk FROM pg_constraint
   WHERE conrelid = 'public.assistant_record'::regclass AND contype = 'f';
  IF v_fk <> 0 THEN
    RAISE EXCEPTION '0156: assistant_record must have no foreign key (it outlives what it records)';
  END IF;
  IF has_table_privilege('authenticated', 'public.assistant_record', 'INSERT')
     OR has_table_privilege('authenticated', 'public.assistant_record', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.assistant_record', 'DELETE')
     OR has_table_privilege('anon', 'public.assistant_record', 'SELECT') THEN
    RAISE EXCEPTION '0156: no client role may write assistant_record, and anon may not read it';
  END IF;
  IF has_function_privilege('anon', 'public.assistant_request_marks()', 'EXECUTE') THEN
    RAISE EXCEPTION '0156: anon may not call assistant_request_marks';
  END IF;
END
$post$;
