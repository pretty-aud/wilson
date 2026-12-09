-- =============================================================================
-- 0158_assistant_record_hardened.sql: the assistant's record closed once, and
-- its names checked tighter (review round 2 of 0157; 0157 stays as applied).
--
-- What and why:
--   1. `classes` holds only the seven class names the server records (facts,
--      detail, money_budget, money_sales, client, notes, courses): 0157 checked
--      their shape only. `tools`: none empty or missing (0157's check let '{""}'
--      and '{NULL}' through); still a shape, not a list, since other builds add
--      tools of their own (the server writes a made-up name as "unknown").
--   2. A record is closed once: a row whose state is no longer 'started' does
--      not change (a trigger), so the trail cannot be rewritten after the fact
--      through the closing columns.
--   3. Post-conditions: the server may update exactly the twelve closing
--      columns and can read back its id; no policy lets a client role write
--      (replay-safe, where 0157's exact policy count is not).
--
-- Lock: the two checks are replaced NOT VALID (a brief ACCESS EXCLUSIVE lock,
-- no scan), then validated under SHARE UPDATE EXCLUSIVE; the trigger takes a
-- brief SHARE ROW EXCLUSIVE lock. A table only this build writes, a handful of
-- rows; lock_timeout 4 s. Every row is kept: a row that broke a check would
-- stop this file, never change. Re-runnable.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- ── 1. Names only ─────────────────────────────────────────────────────────────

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

-- ── 2. Closed once ────────────────────────────────────────────────────────────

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
  -- Exactly the twelve closing columns, no other: every column of the table is checked.
  IF EXISTS (
    SELECT 1 FROM pg_attribute a
     WHERE a.attrelid = 'public.assistant_record'::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND has_column_privilege('service_role', 'public.assistant_record', a.attname, 'UPDATE')
           <> (a.attname IN ('state', 'reason', 'classes', 'item_ids', 'tools', 'file_bytes', 'input_tokens',
                             'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'money', 'updated_at'))
  ) THEN
    RAISE EXCEPTION '0158 post-condition: the server may update other columns than the twelve closing ones';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.assistant_record', 'SELECT')
     OR has_table_privilege('service_role', 'public.assistant_record', 'DELETE') THEN
    RAISE EXCEPTION '0158 post-condition: the server must read back its id and never delete';
  END IF;
  IF (SELECT count(*) FROM pg_constraint
       WHERE conrelid = 'public.assistant_record'::regclass AND convalidated
         AND conname IN ('assistant_record_classes_names', 'assistant_record_tools_names')) <> 2 THEN
    RAISE EXCEPTION '0158 post-condition: the two name checks are missing or not validated';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.assistant_record'::regclass
                  AND tgname = 'trg_assistant_record_close_once' AND NOT tgisinternal) THEN
    RAISE EXCEPTION '0158 post-condition: a closed record could still change';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.assistant_record'::regclass AND polcmd IN ('a', 'w', 'd', '*')) THEN
    RAISE EXCEPTION '0158 post-condition: a policy lets a client role write the record';
  END IF;
END
$post$;
