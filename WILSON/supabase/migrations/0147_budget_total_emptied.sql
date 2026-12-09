-- =============================================================================
-- 0147_budget_total_emptied.sql — the assistant, clients and Pipeline, step I: the old Budget amount leaves the project
-- row once its deal holds it.
--
-- APPLIED ON NO DATABASE. It goes to wilson-dev, and anywhere else, only on the owner's word after she answers whether
-- the old Budget amount becomes the bid budget (the controller's ruling of 2026-12-09, 11:45 UTC). It is the first step
-- that takes something away: it empties a column the released app reads, and its guard refuses that app's save of an
-- amount (§3). It also waits for an app build that no longer reads or writes projects.budget_total (build 3's). Until
-- then CI applies it to its own clean database at every push. A dry run on wilson-dev, rolled back: 0 copied, 4
-- emptied and kept, 0 left alone, 0 personal spaces; projects held 3.3 s.
--
-- WHY. projects.budget_total ("Budget total") is money that every member of a project can read. Step D (0143) copied
-- it into the project's deal as the bid budget; the deal follows the money rule. This file takes it off the row where
-- the deal holds the same amount, and stops it being written again, except on a personal space (the controller's
-- ruling of 2026-12-09: no cloud screen ever showed a personal space's amount, and build 3's desktop-to-cloud move
-- writes one there for an arriving personal space).
--
-- WHAT THIS CHANGES
-- -----------------
--   §1  rabbit_private.budget_total_kept: each emptied amount, by project, with its currency and when. No client and no
--       server role holds a privilege on it; the owner alone reads it. Removed with its project.
--       rabbit_private.budget_total_runs: one row of counts per run (copied, emptied, left alone, personal spaces left
--       alone, kept).
--   §2  rabbit_private.empty_budget_totals(): (a) the copy of 0143 again, for an amount typed since; (b) a project
--       whose deal's bid budget equals its amount has the amount kept (§1), then emptied; (c) any other amount is left
--       alone and counted: a deal that holds another bid, and every personal space. The one emptying statement runs
--       with the row's own triggers held back (the history, the live updates, the updated_at stamps: a system
--       cleanup is no person's change, and the amount is not sent again), each put back as it was. Owner only.
--       rabbit_private.restore_budget_totals(): puts each kept amount back on its row where the row holds none, the
--       same way, and forgets what it put back. Owner only.
--   §3  trg_projects_budget_total_guard: a person or a server role that sets an amount on a project that is not a
--       personal space is refused, 42501, "A project's Budget amount is now its deal's Bid budget; only a personal
--       space keeps one on the project." Clearing it, and an unchanged amount, pass. The owner (this file, a restore)
--       is exempt.
--   §4  The run, once; then the post-conditions.
--
-- RESTORE (the owner, one statement):  SELECT rabbit_private.restore_budget_totals();
--
-- One transaction under a 4 s lock_timeout, re-runnable: a second run empties nothing it emptied before and keeps the
-- first kept amount. It takes a SHARE ROW EXCLUSIVE lock on projects (its triggers are held back and its guard is
-- made) until it commits; it is short. No enum, no public table. Suite 149_budget_total_emptied.sql.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0147 refused: % does not bypass row security', current_user;
  END IF;
  IF to_regprocedure('public.copy_budget_totals_to_deals()') IS NULL OR to_regclass('public.project_deals') IS NULL THEN
    RAISE EXCEPTION '0147 refused: 0143 must be applied first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.projects'::regclass AND attname = 'budget_total'
                  AND NOT attisdropped AND format_type(atttypid, atttypmod) = 'numeric(12,2)') THEN
    RAISE EXCEPTION '0147 refused: projects.budget_total is not the numeric(12,2) this file was written for';
  END IF;
  IF to_regnamespace('rabbit_private') IS NULL THEN
    RAISE EXCEPTION '0147 refused: the rabbit_private schema is missing';
  END IF;
  IF (to_regclass('rabbit_private.budget_total_kept') IS NOT NULL
      AND COALESCE(obj_description(to_regclass('rabbit_private.budget_total_kept'), 'pg_class'), '') NOT LIKE '0147:%')
     OR (to_regclass('rabbit_private.budget_total_runs') IS NOT NULL
      AND COALESCE(obj_description(to_regclass('rabbit_private.budget_total_runs'), 'pg_class'), '') NOT LIKE '0147:%') THEN
    RAISE EXCEPTION '0147 refused: a table in rabbit_private has a name this file uses and was not made by it';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.projects'::regclass AND tgname = 'trg_projects_budget_total_guard'
              AND tgfoid <> COALESCE(to_regprocedure('public.fn_projects_budget_total_guard()'), 0)) THEN
    RAISE EXCEPTION '0147 refused: trg_projects_budget_total_guard exists and is not this file''s';
  END IF;
END $$;

-- §1 Where an emptied amount is kept ---------------------------------------------------
CREATE TABLE IF NOT EXISTS rabbit_private.budget_total_kept (
  project_id      uuid PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE ON UPDATE CASCADE,
  budget_total    numeric(12,2) NOT NULL,
  budget_currency text,
  kept_at         timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE rabbit_private.budget_total_kept IS
  '0147: each Budget amount taken off its project row (step I), with its currency and when. The owner alone reads it; '
  'rabbit_private.restore_budget_totals() puts the amounts back. Removed with its project.';
ALTER TABLE rabbit_private.budget_total_kept ENABLE ROW LEVEL SECURITY;
ALTER TABLE rabbit_private.budget_total_kept FORCE ROW LEVEL SECURITY;
REVOKE ALL ON rabbit_private.budget_total_kept FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS rabbit_private.budget_total_runs (
  ran_at              timestamptz PRIMARY KEY DEFAULT clock_timestamp(),
  copied              integer NOT NULL,
  emptied             integer NOT NULL,
  left_alone          integer NOT NULL,
  personal_left_alone integer NOT NULL,
  kept                integer NOT NULL
);
COMMENT ON TABLE rabbit_private.budget_total_runs IS
  '0147: one row per run of rabbit_private.empty_budget_totals(): deals given an amount (copied), amounts taken off '
  'their rows (emptied), amounts left on a project that is not a personal space (left_alone: its deal holds another '
  'bid), personal spaces with an amount (left alone), and the amounts kept in all. The owner alone reads it.';
ALTER TABLE rabbit_private.budget_total_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE rabbit_private.budget_total_runs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON rabbit_private.budget_total_runs FROM PUBLIC, anon, authenticated, service_role;

-- §2 The emptying and the restore --------------------------------------------------------
CREATE OR REPLACE FUNCTION rabbit_private.empty_budget_totals()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_held     text[];
  v_name     text;
  v_state    "char";
  v_copied   integer;
  v_emptied  integer;
  v_left     integer;
  v_personal integer;
  v_kept     integer;
BEGIN
  IF NOT COALESCE((SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user), false) THEN
    RAISE EXCEPTION 'Only the database owner empties the Budget amounts.' USING ERRCODE = '42501';
  END IF;
  -- (a) An amount typed since 0143 reaches its deal first.
  v_copied := public.copy_budget_totals_to_deals();
  -- (b) Kept, then emptied: only where the deal's bid budget is the same amount. The first kept amount stays.
  INSERT INTO rabbit_private.budget_total_kept (project_id, budget_total, budget_currency)
  SELECT p.id, p.budget_total, p.budget_currency
    FROM public.projects p JOIN public.project_deals d ON d.project_id = p.id
   WHERE p.budget_total IS NOT NULL AND p.personal_owner_id IS NULL AND d.bid_budget = p.budget_total
  ON CONFLICT (project_id) DO NOTHING;
  -- The row's own triggers held back for the one statement, each to be put back as it was ('O', 'A' or 'R').
  SELECT array_agg(t.tgname::text || ':' || t.tgenabled::text ORDER BY t.tgname) INTO v_held
    FROM pg_trigger t WHERE t.tgrelid = 'public.projects'::regclass AND NOT t.tgisinternal AND t.tgenabled <> 'D';
  FOREACH v_name IN ARRAY COALESCE(v_held, ARRAY[]::text[]) LOOP
    EXECUTE format('ALTER TABLE public.projects DISABLE TRIGGER %I', split_part(v_name, ':', 1));
  END LOOP;
  UPDATE public.projects p SET budget_total = NULL
    FROM rabbit_private.budget_total_kept k, public.project_deals d
   WHERE k.project_id = p.id AND d.project_id = p.id AND p.personal_owner_id IS NULL
     AND p.budget_total = k.budget_total AND d.bid_budget = p.budget_total;
  GET DIAGNOSTICS v_emptied = ROW_COUNT;
  FOREACH v_name IN ARRAY COALESCE(v_held, ARRAY[]::text[]) LOOP
    v_state := split_part(v_name, ':', 2)::"char";
    EXECUTE format('ALTER TABLE public.projects ENABLE %s TRIGGER %I',
                   CASE v_state WHEN 'A' THEN 'ALWAYS' WHEN 'R' THEN 'REPLICA' ELSE '' END, split_part(v_name, ':', 1));
  END LOOP;
  -- (c) What is left, counted.
  SELECT count(*) FILTER (WHERE personal_owner_id IS NULL), count(*) FILTER (WHERE personal_owner_id IS NOT NULL)
    INTO v_left, v_personal FROM public.projects WHERE budget_total IS NOT NULL;
  SELECT count(*) INTO v_kept FROM rabbit_private.budget_total_kept;
  INSERT INTO rabbit_private.budget_total_runs (copied, emptied, left_alone, personal_left_alone, kept)
  VALUES (v_copied, v_emptied, v_left, v_personal, v_kept);
  RAISE NOTICE '0147: % deal(s) given their amount, % amount(s) emptied, % left alone (another bid), % personal space(s) left alone, % kept',
    v_copied, v_emptied, v_left, v_personal, v_kept;
  RETURN jsonb_build_object('copied', v_copied, 'emptied', v_emptied, 'left_alone', v_left,
                            'personal_left_alone', v_personal, 'kept', v_kept);
END;
$$;
REVOKE ALL ON FUNCTION rabbit_private.empty_budget_totals() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION rabbit_private.empty_budget_totals() IS
  '0147: step I. The copy of 0143 again; then each project (not a personal space) whose deal''s bid budget equals its '
  'Budget amount has the amount kept (budget_total_kept, the first kept amount stays) and emptied, in one statement '
  'with the row''s own triggers held back and put back as they were. Any other amount is left and counted. One '
  'budget_total_runs row per run. The owner only; returns the counts.';

CREATE OR REPLACE FUNCTION rabbit_private.restore_budget_totals()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_held     text[];
  v_name     text;
  v_state    "char";
  v_restored integer;
  v_still    integer;
BEGIN
  IF NOT COALESCE((SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user), false) THEN
    RAISE EXCEPTION 'Only the database owner restores the Budget amounts.' USING ERRCODE = '42501';
  END IF;
  SELECT array_agg(t.tgname::text || ':' || t.tgenabled::text ORDER BY t.tgname) INTO v_held
    FROM pg_trigger t WHERE t.tgrelid = 'public.projects'::regclass AND NOT t.tgisinternal AND t.tgenabled <> 'D';
  FOREACH v_name IN ARRAY COALESCE(v_held, ARRAY[]::text[]) LOOP
    EXECUTE format('ALTER TABLE public.projects DISABLE TRIGGER %I', split_part(v_name, ':', 1));
  END LOOP;
  -- Only a row that holds no amount now; one that holds another keeps it, and its kept amount stays kept.
  WITH back AS (
    UPDATE public.projects p SET budget_total = k.budget_total
      FROM rabbit_private.budget_total_kept k
     WHERE k.project_id = p.id AND p.budget_total IS NULL
    RETURNING p.id
  )
  DELETE FROM rabbit_private.budget_total_kept k USING back WHERE k.project_id = back.id;
  GET DIAGNOSTICS v_restored = ROW_COUNT;
  FOREACH v_name IN ARRAY COALESCE(v_held, ARRAY[]::text[]) LOOP
    v_state := split_part(v_name, ':', 2)::"char";
    EXECUTE format('ALTER TABLE public.projects ENABLE %s TRIGGER %I',
                   CASE v_state WHEN 'A' THEN 'ALWAYS' WHEN 'R' THEN 'REPLICA' ELSE '' END, split_part(v_name, ':', 1));
  END LOOP;
  SELECT count(*) INTO v_still FROM rabbit_private.budget_total_kept;
  RAISE NOTICE '0147: % Budget amount(s) put back on their projects, % still kept', v_restored, v_still;
  RETURN jsonb_build_object('restored', v_restored, 'still_kept', v_still);
END;
$$;
REVOKE ALL ON FUNCTION rabbit_private.restore_budget_totals() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION rabbit_private.restore_budget_totals() IS
  '0147: undoes step I: each kept Budget amount back on its project where the row holds none (one that holds another '
  'amount keeps it, and its kept amount stays), with the row''s own triggers held back as the emptying did. The owner '
  'only; returns the counts.';

-- §3 The guard ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_projects_budget_total_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.budget_total IS NOT NULL
     AND NEW.personal_owner_id IS NULL
     AND (TG_OP = 'INSERT' OR NEW.budget_total IS DISTINCT FROM OLD.budget_total)
     AND (auth.uid() IS NOT NULL OR COALESCE(current_setting('role', true), '') IN ('authenticated', 'anon', 'service_role')) THEN
    RAISE EXCEPTION 'A project''s Budget amount is now its deal''s Bid budget; only a personal space keeps one on the project.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_projects_budget_total_guard() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.fn_projects_budget_total_guard() IS
  '0147: BEFORE INSERT OR UPDATE OF budget_total on projects: a person or a server role that sets an amount on a '
  'project that is not a personal space is refused (42501, one sentence). Clearing it and an unchanged amount pass; a '
  'personal space keeps and takes one (the controller''s ruling, 2026-12-09); the owner is exempt (a restore). A row '
  'that becomes a project from a personal space keeps the amount it had.';
-- CREATE OR REPLACE TRIGGER takes no ACCESS EXCLUSIVE lock on projects.
CREATE OR REPLACE TRIGGER trg_projects_budget_total_guard BEFORE INSERT OR UPDATE OF budget_total ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.fn_projects_budget_total_guard();

-- §4 The run, once ---------------------------------------------------------------------------
DO $$
DECLARE
  v_before text;
  v_after  text;
  v_report jsonb;
BEGIN
  SELECT string_agg(tgname::text || ':' || tgenabled::text, ',' ORDER BY tgname) INTO v_before
    FROM pg_trigger WHERE tgrelid = 'public.projects'::regclass AND NOT tgisinternal;
  v_report := rabbit_private.empty_budget_totals();
  SELECT string_agg(tgname::text || ':' || tgenabled::text, ',' ORDER BY tgname) INTO v_after
    FROM pg_trigger WHERE tgrelid = 'public.projects'::regclass AND NOT tgisinternal;
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION '0147 post-condition failed: the triggers on projects are not as they were (% / %)', v_before, v_after;
  END IF;
  RAISE NOTICE '0147: %', v_report;
END $$;

-- §5 Post-conditions -------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['rabbit_private.budget_total_kept', 'rabbit_private.budget_total_runs'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = t::regclass) THEN
      RAISE EXCEPTION '0147 post-condition failed: row security is not forced on %', t;
    END IF;
    IF has_table_privilege('anon', t, 'SELECT') OR has_table_privilege('authenticated', t, 'SELECT')
       OR has_table_privilege('service_role', t, 'SELECT') OR has_table_privilege('service_role', t, 'UPDATE') THEN
      RAISE EXCEPTION '0147 post-condition failed: a client or server role holds a privilege on %', t;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'rabbit_private.empty_budget_totals()', 'EXECUTE')
     OR has_function_privilege('service_role', 'rabbit_private.empty_budget_totals()', 'EXECUTE')
     OR has_function_privilege('anon', 'rabbit_private.restore_budget_totals()', 'EXECUTE')
     OR has_function_privilege('service_role', 'rabbit_private.restore_budget_totals()', 'EXECUTE') THEN
    RAISE EXCEPTION '0147 post-condition failed: a client or server role may run the emptying or the restore';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.projects'::regclass AND tgname = 'trg_projects_budget_total_guard'
                  AND tgfoid = 'public.fn_projects_budget_total_guard()'::regprocedure AND tgenabled = 'O') THEN
    RAISE EXCEPTION '0147 post-condition failed: the Budget amount guard is not on projects';
  END IF;
  IF EXISTS (SELECT 1 FROM public.projects p JOIN public.project_deals d ON d.project_id = p.id
              WHERE p.personal_owner_id IS NULL AND p.budget_total IS NOT NULL AND d.bid_budget = p.budget_total) THEN
    RAISE EXCEPTION '0147 post-condition failed: a project still holds the amount its deal holds';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM rabbit_private.budget_total_runs) THEN
    RAISE EXCEPTION '0147 post-condition failed: the run left no counts';
  END IF;
END $$;
