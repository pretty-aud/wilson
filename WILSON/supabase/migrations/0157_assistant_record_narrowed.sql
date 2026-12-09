-- =============================================================================
-- 0157_assistant_record_narrowed.sql: the assistant's record, narrowed (the
-- review of 0156).
--
-- What and why:
--   1. The server can no longer delete the record, or rewrite who, where, when
--      or what kind. 0011's default privileges gave service_role ALL on every
--      new table, and 0156's GRANT narrowed nothing. Now service_role keeps
--      SELECT and INSERT, and UPDATE of the columns a turn closes with only.
--      The yearly purge, when it is built, runs as the table's owner.
--   2. `classes` holds only the seven class names the server records (facts,
--      detail, money_budget, money_sales, client, notes, courses). `tools`
--      holds names only: each element lowercase letters and underscores, 1 to
--      64 of them, none empty or missing, so no figure, capital or space can be
--      written there (the server also writes a made-up tool name as
--      "unknown"). A comma inside one element is refused too: the number of
--      commas in the joined text must be one less than the number of elements.
--      Tools are a shape, not a list: other builds add tools of their own.
--   3. The record's id sequence: no client role may use, read or set it (the
--      house does the same on its other audit tables).
--   4. A record is closed once: a row whose state is no longer 'started' is
--      not changed again (a trigger), so the trail cannot be rewritten after
--      the fact through the closing columns.
--
-- Re-running this file restates the grants (a grant added by a later file to
-- service_role on this table would be taken back: restate it there).
--
-- Lock: the checks are added NOT VALID (a brief ACCESS EXCLUSIVE lock, no
-- scan), then validated under SHARE UPDATE EXCLUSIVE; the trigger takes a
-- brief SHARE ROW EXCLUSIVE lock. A table only this build writes, a handful of
-- rows; lock_timeout 4 s. Every row is kept: a row that broke a new check would
-- stop this file, never change. Re-runnable.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- ── 1. What the server may do ─────────────────────────────────────────────────

REVOKE ALL ON public.assistant_record FROM service_role;
GRANT SELECT, INSERT ON public.assistant_record TO service_role;
GRANT UPDATE (state, reason, classes, item_ids, tools, file_bytes,
              input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
              money, updated_at)
  ON public.assistant_record TO service_role;

-- ── 2. Names only ─────────────────────────────────────────────────────────────

ALTER TABLE public.assistant_record DROP CONSTRAINT IF EXISTS assistant_record_classes_names;
ALTER TABLE public.assistant_record ADD CONSTRAINT assistant_record_classes_names CHECK (
  classes <@ ARRAY['facts', 'detail', 'money_budget', 'money_sales', 'client', 'notes', 'courses']::text[]
) NOT VALID;
ALTER TABLE public.assistant_record DROP CONSTRAINT IF EXISTS assistant_record_tools_names;
ALTER TABLE public.assistant_record ADD CONSTRAINT assistant_record_tools_names CHECK (
  cardinality(tools) = 0
  OR (array_to_string(tools, ',', '') ~ '^[a-z_]{1,64}(,[a-z_]{1,64})*$'
      AND length(array_to_string(tools, ',', '')) - length(replace(array_to_string(tools, ',', ''), ',', ''))
          = cardinality(tools) - 1)
) NOT VALID;
ALTER TABLE public.assistant_record VALIDATE CONSTRAINT assistant_record_classes_names;
ALTER TABLE public.assistant_record VALIDATE CONSTRAINT assistant_record_tools_names;

-- ── 3. The id sequence ────────────────────────────────────────────────────────

REVOKE ALL ON SEQUENCE public.assistant_record_id_seq FROM PUBLIC, anon, authenticated;

-- ── 4. Closed once ────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_assistant_record_close_once()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  IF OLD.state IS DISTINCT FROM 'started' THEN
    RAISE EXCEPTION 'assistant_record: a closed record does not change' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_assistant_record_close_once() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_assistant_record_close_once ON public.assistant_record;
CREATE TRIGGER trg_assistant_record_close_once
  BEFORE UPDATE ON public.assistant_record
  FOR EACH ROW EXECUTE FUNCTION public.fn_assistant_record_close_once();

-- ── Post-conditions ───────────────────────────────────────────────────────────

DO $post$
BEGIN
  IF has_table_privilege('service_role', 'public.assistant_record', 'DELETE')
     OR has_table_privilege('service_role', 'public.assistant_record', 'TRUNCATE') THEN
    RAISE EXCEPTION '0157 post-condition: the server may still delete the record';
  END IF;
  -- Exactly the twelve closing columns, no other: every column of the table is checked.
  IF EXISTS (
    SELECT 1 FROM pg_attribute a
     WHERE a.attrelid = 'public.assistant_record'::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND has_column_privilege('service_role', 'public.assistant_record', a.attname, 'UPDATE')
           <> (a.attname IN ('state', 'reason', 'classes', 'item_ids', 'tools', 'file_bytes', 'input_tokens',
                             'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'money', 'updated_at'))
  ) THEN
    RAISE EXCEPTION '0157 post-condition: the server may update other columns than the twelve closing ones';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.assistant_record', 'SELECT') THEN
    RAISE EXCEPTION '0157 post-condition: the server can no longer read back the id it wrote';
  END IF;
  IF NOT (has_table_privilege('service_role', 'public.assistant_record', 'INSERT')
          AND has_column_privilege('service_role', 'public.assistant_record', 'state', 'UPDATE')
          AND has_column_privilege('service_role', 'public.assistant_record', 'tools', 'UPDATE')) THEN
    RAISE EXCEPTION '0157 post-condition: the server can no longer write or close a record';
  END IF;
  IF has_sequence_privilege('authenticated', 'public.assistant_record_id_seq', 'USAGE')
     OR has_sequence_privilege('authenticated', 'public.assistant_record_id_seq', 'UPDATE')
     OR has_sequence_privilege('anon', 'public.assistant_record_id_seq', 'USAGE') THEN
    RAISE EXCEPTION '0157 post-condition: a client role may still use the record''s id sequence';
  END IF;
  IF (SELECT count(*) FROM pg_constraint
       WHERE conrelid = 'public.assistant_record'::regclass AND convalidated
         AND conname IN ('assistant_record_classes_names', 'assistant_record_tools_names')) <> 2 THEN
    RAISE EXCEPTION '0157 post-condition: the two name checks are missing or not validated';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.assistant_record'::regclass
                  AND tgname = 'trg_assistant_record_close_once' AND NOT tgisinternal) THEN
    RAISE EXCEPTION '0157 post-condition: a closed record could still change';
  END IF;
  -- No policy lets a client role write (a later file may add read policies; replaying stays safe).
  IF EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.assistant_record'::regclass AND polcmd IN ('a', 'w', 'd', '*')) THEN
    RAISE EXCEPTION '0157 post-condition: a policy lets a client role write the record';
  END IF;
END
$post$;
