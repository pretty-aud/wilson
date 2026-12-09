-- =============================================================================
-- 0147_budget_total_emptied.sql — the assistant, clients and Pipeline, step I: the old Budget amount leaves the project
-- row once its deal holds it. THIS FILE ONLY ADDS; the change runs on the owner's call, after she answers.
--
-- WHAT APPLYING THIS FILE DOES: two tables and four functions in rabbit_private, and the guard function with no trigger
-- (five functions in all). It changes no value and puts no trigger on projects. It is safe in a by-hand run of every file in order, and CI applies
-- it to its own clean database at every push.
--
-- THE CHANGE ITSELF, ONLY ON THE OWNER'S WORD AFTER SHE ANSWERS whether the old Budget amount becomes the bid budget
-- (the controller's rulings of 2026-12-09, 11:45 and 12:09 UTC; on NO database tonight):
--     SELECT rabbit_private.step_i_go();      -- the guard's trigger, then the emptying; returns the counts
--     SELECT rabbit_private.step_i_undo();    -- every kept amount back where the row holds none; the trigger dropped
-- A rolled-back dry run of the emptying on wilson-dev (11:34 UTC): 0 copied, 4 emptied and kept, 0 left alone, 0
-- personal spaces; projects held 3.3 s.
-- What the undo does not take back: a deal that the go made for a project that had none (§2 a) stays, holding the
-- amount as its bid budget. List them by their history lines: edit_history rows of entity_type 'project_deals',
-- action 'create', via 'system', written at the go's time (its row's ran_at in rabbit_private.budget_total_runs).
-- A limit: "never had one" reads the edit history, which is kept 90 days (0012's purge) and whose new kinds lose
-- their project to a run of edit_history_restamp() (0108; handbook 4.9). A deal a person removed longer ago than that,
-- or before such a run, is not known to have existed, so the go makes it again with the old amount. Run step I within
-- 90 days of 0143 on an environment, or first run it rolled back (BEGIN; SELECT rabbit_private.step_i_go();
-- ROLLBACK;) and read `copied`.
--
-- ONLY WITH THE APP THAT STOPPED WRITING IT. The app released before this track sets the amount on a company project
-- in four places: the Budget field of the Projects page and of the project's settings, New project with an amount
-- typed, a duplicate of a project that holds one, and the move of a local project into the cloud. Once step_i_go() has
-- run, each of those is refused whole, 42501, with the guard's sentence (§3); that app's adapter shows it as
-- "[supabase] A project's Budget amount is now its deal's Bid budget; only a personal space keeps one on the
-- project." So step_i_go() runs on an environment only together with, or after, the app version that no longer writes
-- the column (build 3's), and only once every installed desktop app that the environment serves is that version or
-- newer. An older app also shows the field empty where the emptying emptied it.
--
-- WHAT THE EMPTYING HOLDS BACK. Its one UPDATE runs with every enabled trigger on projects disabled, each put back
-- exactly as it was before the function returns. On purpose: the history recorders (trg_projects_edit_history,
-- trg_projects_moth_history_upd), so the figure is not written into history again; the updated_at stamps
-- (projects_touch, projects_touch_last, trg_projects_audit), so a cleanup is nobody's activity and project lists keep
-- their order; and the live updates (trg_projects_realtime, trg_projects_ws_realtime), so the amount is not sent to
-- every open window one last time. The rest (the guards and the other followers) do nothing on a change of
-- budget_total alone and are held back with them. From the first DISABLE to the COMMIT the table is locked against
-- writers (SHARE ROW EXCLUSIVE; reads go on; a write waits, up to its own lock_timeout); the guard's CREATE TRIGGER
-- takes the same lock. step_i_go() and step_i_undo() set a 4 s lock_timeout for their own transaction.
--
-- WHAT THIS CHANGES
-- -----------------
--   §1  rabbit_private.budget_total_kept: each emptied amount, by project, with its currency and when. No client and no
--       server role holds a privilege on it; the owner alone reads it. Removed with its project.
--       rabbit_private.budget_total_runs: one row of counts per run (copied, emptied, left alone, personal spaces left
--       alone, kept).
--   §2  rabbit_private.empty_budget_totals(): (a) a project with an amount and no deal, that never had one (no deal in
--       its history), gets a deal holding the amount; a deal that is there is never touched, so a bid budget the money
--       audience cleared stays cleared and a deal they removed stays removed; (b) a project whose deal's bid budget
--       equals its amount has the amount kept (§1), then emptied in the one statement above; (c) any other amount is
--       left alone and counted: a deal that holds another bid or none, a removed deal, and every personal space.
--       rabbit_private.restore_budget_totals(): puts each kept amount back on its row where the row holds none, the
--       same way, and forgets what it put back.
--   §3  public.fn_projects_budget_total_guard(), for the trigger step_i_go() makes: a person or a server role that sets
--       an amount on a project that is not a personal space, or turns a personal space holding one into a project, is
--       refused, 42501, "A project's Budget amount is now its deal's Bid budget; only a personal space keeps one on the
--       project." Clearing it, and an unchanged amount, pass. The owner is exempt (a restore).
--   §4  rabbit_private.step_i_go() and rabbit_private.step_i_undo(). Owner only.
--
-- One transaction under a 4 s lock_timeout, re-runnable (a re-run changes nothing a run of step_i_go() did). The kept
-- table's foreign key takes a short SHARE ROW EXCLUSIVE lock on projects. No enum, no public table. Suite
-- 149_budget_total_emptied.sql.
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
  'rabbit_private.step_i_undo() puts the amounts back. Removed with its project.';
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
  '0147: one row per run of rabbit_private.empty_budget_totals(): deals made for an amount (copied), amounts taken off '
  'their rows (emptied), amounts left on a project that is not a personal space (left_alone), personal spaces with '
  'an amount (left alone), and the amounts kept in all. The owner alone reads it.';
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
  -- The table first, so no trigger changes between the list read below and the COMMIT.
  LOCK TABLE public.projects IN SHARE ROW EXCLUSIVE MODE;
  -- (a) A deal only for a project that has none and never had one; a deal that is there is never touched.
  INSERT INTO public.project_deals (project_id, workspace_id, bid_budget)
  SELECT p.id, p.workspace_id, p.budget_total FROM public.projects p
   WHERE p.budget_total IS NOT NULL AND p.personal_owner_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.project_deals d WHERE d.project_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM public.edit_history h WHERE h.entity_type = 'project_deals' AND h.project_id = p.id)
  ON CONFLICT (project_id) DO NOTHING;
  GET DIAGNOSTICS v_copied = ROW_COUNT;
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
  RAISE NOTICE '0147: % deal(s) made for an amount, % amount(s) emptied, % left alone, % personal space(s) left alone, % kept',
    v_copied, v_emptied, v_left, v_personal, v_kept;
  RETURN jsonb_build_object('copied', v_copied, 'emptied', v_emptied, 'left_alone', v_left,
                            'personal_left_alone', v_personal, 'kept', v_kept);
END;
$$;
REVOKE ALL ON FUNCTION rabbit_private.empty_budget_totals() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION rabbit_private.empty_budget_totals() IS
  '0147: step I''s emptying, called by step_i_go(). A deal only for a project with an amount that has none and never '
  'had one; then each project (not a personal space) whose deal''s bid budget equals its Budget amount has the amount '
  'kept (budget_total_kept, the first kept amount stays) and emptied, in one statement with the row''s own triggers '
  'held back and put back as they were. Any other amount is left and counted. One budget_total_runs row per run. '
  'The owner only; returns the counts.';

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
  LOCK TABLE public.projects IN SHARE ROW EXCLUSIVE MODE;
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
  '0147: each kept Budget amount back on its project where the row holds none (one that holds another amount keeps '
  'it, and its kept amount stays), with the row''s own triggers held back as the emptying did. Called by '
  'step_i_undo(). The owner only; returns the counts.';

-- §3 The guard (its trigger is step_i_go()'s) --------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_projects_budget_total_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.budget_total IS NOT NULL
     AND NEW.personal_owner_id IS NULL
     AND (TG_OP = 'INSERT' OR NEW.budget_total IS DISTINCT FROM OLD.budget_total OR OLD.personal_owner_id IS NOT NULL)
     AND (auth.uid() IS NOT NULL OR COALESCE(current_setting('role', true), '') IN ('authenticated', 'anon', 'service_role')) THEN
    RAISE EXCEPTION 'A project''s Budget amount is now its deal''s Bid budget; only a personal space keeps one on the project.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_projects_budget_total_guard() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.fn_projects_budget_total_guard() IS
  '0147: for trg_projects_budget_total_guard, BEFORE INSERT OR UPDATE OF budget_total, personal_owner_id on projects, '
  'which rabbit_private.step_i_go() makes: a person or a server role that sets an amount on a project that is not a '
  'personal space, or turns a personal space holding one into a project, is refused (42501, one sentence). Clearing '
  'it and an unchanged amount pass; a personal space keeps and takes one (the controller''s ruling, 2026-12-09); the '
  'owner is exempt (a restore).';

-- §4 The go and the undo ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION rabbit_private.step_i_go()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT COALESCE((SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user), false) THEN
    RAISE EXCEPTION 'Only the database owner runs step I.' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('lock_timeout', '4s', true);
  CREATE OR REPLACE TRIGGER trg_projects_budget_total_guard BEFORE INSERT OR UPDATE OF budget_total, personal_owner_id
    ON public.projects FOR EACH ROW EXECUTE FUNCTION public.fn_projects_budget_total_guard();
  RETURN rabbit_private.empty_budget_totals();
END;
$$;
REVOKE ALL ON FUNCTION rabbit_private.step_i_go() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION rabbit_private.step_i_go() IS
  '0147: step I, on the owner''s word after she answers: makes trg_projects_budget_total_guard on projects, then runs '
  'empty_budget_totals() and returns its counts. Only with the app that stopped writing budget_total (the file''s '
  'header). Undone by step_i_undo(). The owner only.';

CREATE OR REPLACE FUNCTION rabbit_private.step_i_undo()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_report jsonb;
BEGIN
  IF NOT COALESCE((SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user), false) THEN
    RAISE EXCEPTION 'Only the database owner undoes step I.' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('lock_timeout', '4s', true);
  v_report := rabbit_private.restore_budget_totals();
  DROP TRIGGER IF EXISTS trg_projects_budget_total_guard ON public.projects;
  RETURN v_report || jsonb_build_object('guard', 'removed');
END;
$$;
REVOKE ALL ON FUNCTION rabbit_private.step_i_undo() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION rabbit_private.step_i_undo() IS
  '0147: undoes step I: every kept Budget amount back on its row where the row holds none (restore_budget_totals), '
  'then the guard''s trigger dropped. The owner only; returns the counts.';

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
  FOREACH t IN ARRAY ARRAY['rabbit_private.empty_budget_totals()', 'rabbit_private.restore_budget_totals()',
                            'rabbit_private.step_i_go()', 'rabbit_private.step_i_undo()'] LOOP
    IF has_function_privilege('anon', t, 'EXECUTE') OR has_function_privilege('authenticated', t, 'EXECUTE')
       OR has_function_privilege('service_role', t, 'EXECUTE') THEN
      RAISE EXCEPTION '0147 post-condition failed: a client or server role may run %', t;
    END IF;
    IF (SELECT proconfig FROM pg_proc WHERE oid = t::regprocedure) IS DISTINCT FROM ARRAY['search_path=public'] THEN
      RAISE EXCEPTION '0147 post-condition failed: % does not carry the house search_path', t;
    END IF;
  END LOOP;
  IF to_regprocedure('public.fn_projects_budget_total_guard()') IS NULL THEN
    RAISE EXCEPTION '0147 post-condition failed: the guard function is missing';
  END IF;
END $$;
