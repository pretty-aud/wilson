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
--   2. `classes` and `tools` hold names only: each element lowercase letters
--      and underscores, 1 to 64 of them, so no client name or figure can be
--      written there (the server also writes a made-up tool name as
--      "unknown"). A comma inside one element is refused too: the number of
--      commas in the joined text must be one less than the number of elements.
--   3. The record's id sequence: no client role may use, read or set it (the
--      house does the same on its other audit tables).
--
-- Lock: ADD CONSTRAINT takes an ACCESS EXCLUSIVE lock on assistant_record (a
-- table only this build writes, a handful of rows) and checks every row;
-- lock_timeout 4 s. Every row is kept: a row that broke a new check would stop
-- this file, never change. Re-runnable.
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
  array_to_string(classes, ',', '') ~ '^([a-z_]{1,64}(,[a-z_]{1,64})*)?$'
  AND length(array_to_string(classes, ',', '')) - length(replace(array_to_string(classes, ',', ''), ',', ''))
      = greatest(cardinality(classes) - 1, 0)
);
ALTER TABLE public.assistant_record DROP CONSTRAINT IF EXISTS assistant_record_tools_names;
ALTER TABLE public.assistant_record ADD CONSTRAINT assistant_record_tools_names CHECK (
  array_to_string(tools, ',', '') ~ '^([a-z_]{1,64}(,[a-z_]{1,64})*)?$'
  AND length(array_to_string(tools, ',', '')) - length(replace(array_to_string(tools, ',', ''), ',', ''))
      = greatest(cardinality(tools) - 1, 0)
);

-- ── 3. The id sequence ────────────────────────────────────────────────────────

REVOKE ALL ON SEQUENCE public.assistant_record_id_seq FROM PUBLIC, anon, authenticated;

-- ── Post-conditions ───────────────────────────────────────────────────────────

DO $post$
BEGIN
  IF has_table_privilege('service_role', 'public.assistant_record', 'DELETE')
     OR has_table_privilege('service_role', 'public.assistant_record', 'TRUNCATE') THEN
    RAISE EXCEPTION '0157 post-condition: the server may still delete the record';
  END IF;
  IF has_column_privilege('service_role', 'public.assistant_record', 'workspace_id', 'UPDATE')
     OR has_column_privilege('service_role', 'public.assistant_record', 'actor_user_id', 'UPDATE')
     OR has_column_privilege('service_role', 'public.assistant_record', 'kind', 'UPDATE')
     OR has_column_privilege('service_role', 'public.assistant_record', 'created_at', 'UPDATE') THEN
    RAISE EXCEPTION '0157 post-condition: the server may still rewrite who, what or when';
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
       WHERE conrelid = 'public.assistant_record'::regclass
         AND conname IN ('assistant_record_classes_names', 'assistant_record_tools_names')) <> 2 THEN
    RAISE EXCEPTION '0157 post-condition: the two name checks are missing';
  END IF;
  IF (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.assistant_record'::regclass) <> 1 THEN
    RAISE EXCEPTION '0157 post-condition: the record must have exactly its one read policy';
  END IF;
END
$post$;
