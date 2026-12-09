-- =============================================================================
-- 149_budget_total_emptied.sql — the assistant, clients and Pipeline, step I (0147): the file only adds; on the owner's
-- call, step_i_go() makes the guard and takes the old Budget amount off the project row where its deal holds it (kept
-- for step_i_undo()), and the amount is not written again except on a personal space. No public table.
--
-- A. Structure.  B. step_i_go().  C. The guard.  E. Failing controls (planted, rolled back).  D. step_i_undo().
--
-- Fixtures, company A, made by postgres with no signed-in person (the guard's exemption): R1 'Billboard' with an amount
-- its deal holds; R2 'Zenith' whose deal holds another bid; R3 'Acme' with an amount and no deal, ever; R5 'Lantern'
-- whose deal holds another bid; R6 'Orchard' whose deal's bid was cleared; R7 'Harbor' whose deal was removed; PS a
-- personal space with an amount. PM is R2's manager, MB a member seat of R2, P the personal space's owner; user_a the
-- admin.
-- =============================================================================

BEGIN;
SELECT plan(31);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('14900000-0000-0000-0000-000000000001'::uuid, 'pm_149@test.local'),
    ('14900000-0000-0000-0000-000000000002'::uuid, 'mb_149@test.local'),
    ('14900000-0000-0000-0000-000000000003'::uuid, 'p_149@test.local')) u(id, email)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', '14900000-0000-0000-0000-000000000001', 'user', 't149_pm', 'Kim', true),
  ('11111111-1111-1111-1111-111111111111', '14900000-0000-0000-0000-000000000002', 'user', 't149_mb', 'Dana', true),
  ('11111111-1111-1111-1111-111111111111', '14900000-0000-0000-0000-000000000003', 'user', 't149_p', 'Sam', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;
SELECT set_config('request.jwt.claims', '{}', true);
INSERT INTO public.projects (id, workspace_id, title, created_by, is_private, personal_owner_id, budget_total, budget_currency) VALUES
  ('b1490000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Billboard', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 50000, 'USD'),
  ('b1490000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Zenith', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 70000, 'EUR'),
  ('b1490000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'Acme', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 30000, 'USD'),
  ('b1490000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'Lantern', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 80000, 'USD'),
  ('b1490000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'Orchard', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 60000, 'USD'),
  ('b1490000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 'Harbor', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 40000, 'USD'),
  ('b1490000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', 'Personal space', '14900000-0000-0000-0000-000000000003', true, '14900000-0000-0000-0000-000000000003', 1000, 'USD');
INSERT INTO public.project_members (project_id, user_id, workspace_id, project_role) VALUES
  ('b1490000-0000-0000-0000-000000000002', '14900000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1490000-0000-0000-0000-000000000002', '14900000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1490000-0000-0000-0000-000000000009', '14900000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'manager');
INSERT INTO public.project_deals (project_id, bid_budget) VALUES
  ('b1490000-0000-0000-0000-000000000001', 50000),
  ('b1490000-0000-0000-0000-000000000002', 65000),
  ('b1490000-0000-0000-0000-000000000005', 90000),
  ('b1490000-0000-0000-0000-000000000006', NULL),
  ('b1490000-0000-0000-0000-000000000007', 40000);
-- Harbor's deal is removed: its history keeps the deal, so step I makes it no new one.
DELETE FROM public.project_deals WHERE project_id = 'b1490000-0000-0000-0000-000000000007';

CREATE FUNCTION public.t149_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"service_role"}' ELSE
    json_build_object('sub', p_user, 'role', 'authenticated',
      'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text END, true);
END;
$f$;
CREATE FUNCTION public.t149_err(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  s text;
BEGIN
  EXECUTE p_sql;
  RETURN 'no refusal';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS s = RETURNED_SQLSTATE;
  RETURN s;
END;
$f$;
CREATE FUNCTION public.t149_msg(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE p_sql;
  RETURN 'no refusal';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END;
$f$;
CREATE FUNCTION public.t149_rows(p_sql text) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  EXECUTE p_sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t149_as(uuid, text, uuid), public.t149_err(text), public.t149_msg(text), public.t149_rows(text)
  TO authenticated, service_role;
-- What step I must leave as it was.
SELECT set_config('t149.r1_updated', (SELECT updated_at::text FROM public.projects WHERE id = 'b1490000-0000-0000-0000-000000000001'), true);
SELECT set_config('t149.r1_history', (SELECT count(*)::text FROM public.edit_history WHERE entity_id = 'b1490000-0000-0000-0000-000000000001'), true);
SELECT set_config('t149.triggers', (SELECT string_agg(tgname::text || ':' || tgenabled::text, ',' ORDER BY tgname) FROM pg_trigger
                                      WHERE tgrelid = 'public.projects'::regclass AND NOT tgisinternal
                                        AND tgname <> 'trg_projects_budget_total_guard'), true);

-- ── A. Structure ────────────────────────────────────────────────────────────
SELECT ok(to_regprocedure('public.fn_projects_budget_total_guard()') IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.projects'::regclass
                           AND tgname = 'trg_projects_budget_total_guard'
                           AND tgfoid <> 'public.fn_projects_budget_total_guard()'::regprocedure),
  'A1 the guard function is there; its trigger is step_i_go()''s to make');
SELECT ok((SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
            WHERE oid IN ('rabbit_private.budget_total_kept'::regclass, 'rabbit_private.budget_total_runs'::regclass))
          AND NOT has_table_privilege('authenticated', 'rabbit_private.budget_total_kept', 'SELECT')
          AND NOT has_table_privilege('service_role', 'rabbit_private.budget_total_kept', 'SELECT')
          AND NOT has_table_privilege('anon', 'rabbit_private.budget_total_runs', 'SELECT'),
  'A2 the kept amounts and the counts: row security forced, no client or server role reads them');
SELECT ok(NOT has_function_privilege('authenticated', 'rabbit_private.step_i_go()', 'EXECUTE')
          AND NOT has_function_privilege('service_role', 'rabbit_private.step_i_go()', 'EXECUTE')
          AND NOT has_function_privilege('service_role', 'rabbit_private.step_i_undo()', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'rabbit_private.empty_budget_totals()', 'EXECUTE')
          AND (SELECT bool_and(proconfig = ARRAY['search_path=public']) FROM pg_proc
                WHERE oid IN ('rabbit_private.empty_budget_totals()'::regprocedure, 'rabbit_private.restore_budget_totals()'::regprocedure,
                              'rabbit_private.step_i_go()'::regprocedure, 'rabbit_private.step_i_undo()'::regprocedure)),
  'A3 the go, the undo, the emptying and the restore are the owner''s, with the house search_path');

-- ── B. step_i_go() ──────────────────────────────────────────────────────────
-- Its own statement: it holds the row's triggers back, which no statement reading projects may wrap.
SELECT set_config('t149.report', rabbit_private.step_i_go()::text, true);
SELECT is((SELECT COALESCE(p.budget_total::text, 'none') || '/' || k.budget_total::text || '/' || k.budget_currency
             FROM public.projects p JOIN rabbit_private.budget_total_kept k ON k.project_id = p.id
            WHERE p.id = 'b1490000-0000-0000-0000-000000000001'),
  'none/50000.00/USD', 'B1 an amount its deal holds is taken off the row and kept, with its currency');
SELECT is((SELECT d.bid_budget::text || '/' || COALESCE(p.budget_total::text, 'none') || '/' || k.budget_total::text
             FROM public.projects p JOIN public.project_deals d ON d.project_id = p.id
             JOIN rabbit_private.budget_total_kept k ON k.project_id = p.id
            WHERE p.id = 'b1490000-0000-0000-0000-000000000003'),
  '30000.00/none/30000.00', 'B2 an amount on a project that never had a deal gets one first, then is taken off and kept');
SELECT is((SELECT p.budget_total::text || '/' || (k.project_id IS NULL)::text
             FROM public.projects p LEFT JOIN rabbit_private.budget_total_kept k ON k.project_id = p.id
            WHERE p.id = 'b1490000-0000-0000-0000-000000000002'),
  '70000.00/true', 'B3 an amount whose deal holds another bid is left on the row, not kept');
SELECT is((SELECT p.budget_total::text || '/' || (k.project_id IS NULL)::text
             FROM public.projects p LEFT JOIN rabbit_private.budget_total_kept k ON k.project_id = p.id
            WHERE p.id = 'b1490000-0000-0000-0000-000000000009'),
  '1000.00/true', 'B4 a personal space keeps its amount (the controller''s ruling)');
SELECT is((SELECT count(*)::text FROM public.edit_history WHERE entity_id = 'b1490000-0000-0000-0000-000000000001'),
  current_setting('t149.r1_history'), 'B5 the emptying writes no history line (the figure is not written again)');
SELECT is((SELECT updated_at::text FROM public.projects WHERE id = 'b1490000-0000-0000-0000-000000000001'),
  current_setting('t149.r1_updated'), 'B6 nor stamps the row as changed (a cleanup is nobody''s activity)');
SELECT is((SELECT string_agg(tgname::text || ':' || tgenabled::text, ',' ORDER BY tgname) FROM pg_trigger
            WHERE tgrelid = 'public.projects'::regclass AND NOT tgisinternal AND tgname <> 'trg_projects_budget_total_guard'),
  current_setting('t149.triggers'), 'B7 every other trigger on projects is back as it was');
SELECT ok((SELECT tgtype & 2 = 2 AND tgtype & 4 = 4 AND tgtype & 16 = 16 AND tgenabled = 'O'
             AND (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM unnest(tgattr) k JOIN pg_attribute a ON a.attrelid = tgrelid AND a.attnum = k)
                 = ARRAY['budget_total', 'personal_owner_id']
             FROM pg_trigger WHERE tgrelid = 'public.projects'::regclass AND tgname = 'trg_projects_budget_total_guard'),
  'B8 the guard''s trigger is made: BEFORE INSERT, and BEFORE UPDATE OF budget_total, personal_owner_id');
SELECT ok((current_setting('t149.report')::jsonb ->> 'emptied')::int >= 2
          AND (current_setting('t149.report')::jsonb ->> 'personal_left_alone')::int >= 1
          AND (SELECT emptied FROM rabbit_private.budget_total_runs ORDER BY ran_at DESC LIMIT 1)
              = (current_setting('t149.report')::jsonb ->> 'emptied')::int,
  'B9 the run is counted (emptied, personal spaces left alone), and its row of counts is kept');
SELECT is((SELECT COALESCE(d.bid_budget::text, 'none') || '/' || p.budget_total::text
             FROM public.projects p JOIN public.project_deals d ON d.project_id = p.id
            WHERE p.id = 'b1490000-0000-0000-0000-000000000006'),
  'none/60000.00', 'B10 a bid budget the money audience cleared stays cleared, and the amount stays on the row');
SELECT is((SELECT (SELECT count(*) FROM public.project_deals WHERE project_id = p.id)::text || '/' || p.budget_total::text
             FROM public.projects p WHERE p.id = 'b1490000-0000-0000-0000-000000000007'),
  '0/40000.00', 'B11 a deal that was removed is not made again, and the amount stays on the row');
SELECT is((rabbit_private.step_i_go() ->> 'emptied')::int, 0, 'B12 a second go empties nothing more');

-- ── C. The guard ────────────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT public.t149_as('14900000-0000-0000-0000-000000000002', 'user');
SELECT is(public.t149_err($$UPDATE public.projects SET budget_total = 1 WHERE id = 'b1490000-0000-0000-0000-000000000002'$$), '42501',
  'C1 a member seat may not set an amount on a project');
SELECT public.t149_as('14900000-0000-0000-0000-000000000001', 'user');
SELECT is(public.t149_msg($$UPDATE public.projects SET budget_total = 71000 WHERE id = 'b1490000-0000-0000-0000-000000000002'$$),
  '42501 A project''s Budget amount is now its deal''s Bid budget; only a personal space keeps one on the project.',
  'C2 nor its manager, who is told where the amount lives now');
SELECT is(public.t149_rows($$UPDATE public.projects SET budget_total = budget_total, title = 'Zenith' WHERE id = 'b1490000-0000-0000-0000-000000000002'$$), 1,
  'C3 an unchanged amount passes (a whole-row save)');
SELECT public.t149_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t149_err($$UPDATE public.projects SET budget_total = 1 WHERE id = 'b1490000-0000-0000-0000-000000000001'$$), '42501',
  'C4 nor an admin');
SELECT is(public.t149_err($$INSERT INTO public.projects (title, budget_total) VALUES ('Lantern 2', 5)$$), '42501',
  'C5 a new project is not made with an amount');
SELECT public.t149_as('14900000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t149_rows($$UPDATE public.projects SET budget_total = 1200 WHERE id = 'b1490000-0000-0000-0000-000000000009'$$), 1,
  'C6 a personal space''s owner sets its amount');
RESET ROLE;
SELECT public.t149_as(NULL, NULL);
SET LOCAL ROLE service_role;
SELECT is(public.t149_err($$UPDATE public.projects SET budget_total = 1 WHERE id = 'b1490000-0000-0000-0000-000000000001'$$), '42501',
  'C7 nor the server role on a project');
SELECT is(public.t149_rows($$UPDATE public.projects SET budget_total = 1300 WHERE id = 'b1490000-0000-0000-0000-000000000009'$$), 1,
  'C8 the server role on a personal space (the desktop-to-cloud move)');
SELECT is(public.t149_msg($$UPDATE public.projects SET personal_owner_id = NULL WHERE id = 'b1490000-0000-0000-0000-000000000009'$$),
  '42501 A project''s Budget amount is now its deal''s Bid budget; only a personal space keeps one on the project.',
  'C9 a personal space holding an amount does not become a project with it');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT public.t149_as('14900000-0000-0000-0000-000000000001', 'user');
SELECT is(public.t149_rows($$UPDATE public.projects SET budget_total = NULL WHERE id = 'b1490000-0000-0000-0000-000000000002'$$), 1,
  'C10 clearing an amount left on a project passes');
RESET ROLE;
SELECT set_config('request.jwt.claims', '{}', true);
SELECT is(public.t149_rows($$UPDATE public.projects SET budget_total = 31000 WHERE id = 'b1490000-0000-0000-0000-000000000003'$$), 1,
  'C11 the owner may (a restore)');

-- ── E. Failing controls ─────────────────────────────────────────────────────
CREATE FUNCTION public.t149_plant(p_fn regprocedure, p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  d text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(d) - length(replace(d, p_from, ''))) / length(p_from) <> 1 THEN
    RAISE EXCEPTION 'plant: % is not found exactly once in %', p_from, p_fn;
  END IF;
  EXECUTE replace(d, p_from, p_to);
END;
$f$;
SELECT public.t149_plant('public.fn_projects_budget_total_guard()', 'AND NEW.personal_owner_id IS NULL', 'AND false');
SET LOCAL ROLE authenticated;
SELECT public.t149_as('14900000-0000-0000-0000-000000000002', 'user');
SELECT is(public.t149_err($$UPDATE public.projects SET budget_total = 2 WHERE id = 'b1490000-0000-0000-0000-000000000002'$$), 'no refusal',
  'E1 control: without the guard a member seat sets an amount (C1 would fail)');
RESET ROLE;
SELECT set_config('request.jwt.claims', '{}', true);
SELECT public.t149_plant('rabbit_private.empty_budget_totals()', 'p.personal_owner_id IS NULL AND d.bid_budget = p.budget_total',
                         'p.personal_owner_id IS NULL');
SELECT public.t149_plant('rabbit_private.empty_budget_totals()', 'AND p.budget_total = k.budget_total AND d.bid_budget = p.budget_total;',
                         'AND p.budget_total = k.budget_total;');
SELECT set_config('t149.e2', rabbit_private.empty_budget_totals()::text, true);
SELECT is((SELECT COALESCE(budget_total::text, 'none') FROM public.projects WHERE id = 'b1490000-0000-0000-0000-000000000005'), 'none',
  'E2 control: without the deal''s test an amount its deal does not hold is emptied (B3 would fail)');
SELECT public.t149_plant('rabbit_private.empty_budget_totals()',
                         'AND NOT EXISTS (SELECT 1 FROM public.edit_history h WHERE h.entity_type = ''project_deals'' AND h.project_id = p.id)', '');
SELECT set_config('t149.e3', rabbit_private.empty_budget_totals()::text, true);
SELECT is((SELECT count(*)::int FROM public.project_deals WHERE project_id = 'b1490000-0000-0000-0000-000000000007'), 1,
  'E3 control: without the history test a removed deal is made again (B11 would fail)');

-- ── D. step_i_undo() ────────────────────────────────────────────────────────
SELECT set_config('t149.undo', rabbit_private.step_i_undo()::text, true);
SELECT ok((current_setting('t149.undo')::jsonb ->> 'restored')::int >= 1
          AND (SELECT budget_total FROM public.projects WHERE id = 'b1490000-0000-0000-0000-000000000001') = 50000
          AND NOT EXISTS (SELECT 1 FROM rabbit_private.budget_total_kept WHERE project_id = 'b1490000-0000-0000-0000-000000000001')
          AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.projects'::regclass AND tgname = 'trg_projects_budget_total_guard'),
  'D1 the undo puts a kept amount back on its row, forgets it, and drops the guard''s trigger');
SELECT is((SELECT p.budget_total::text || '/' || k.budget_total::text FROM public.projects p
             JOIN rabbit_private.budget_total_kept k ON k.project_id = p.id WHERE p.id = 'b1490000-0000-0000-0000-000000000003'),
  '31000.00/30000.00', 'D2 a row that holds another amount keeps it, and its kept amount stays kept');

SELECT * FROM finish();
ROLLBACK;
