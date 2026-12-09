-- =============================================================================
-- 145_project_deals.sql — the assistant, clients and Pipeline, step D (0143): a project's deal, its payments and its
-- links, the deal row a stage brings, and the copy of the old Budget amount. project_payments and project_links are
-- COVERED_BY this suite.
--
-- A. Structure.  B. Who reads a deal (the money rule).  C. Who writes a deal.  D. Payments.  E. Links.
-- F. A stage brings its deal row.  G. The copy.  H. History.  I. Failing controls, planted in this rolled-back run.
--
-- The cast, company A: admin (user_a); M1 a company manager who manages Billboard; M2 a company manager who does not;
-- PM a basic user with Billboard's manager seat; RV Billboard's reviewer; MB Billboard's member seat; BU a basic user
-- with no seat and a personal space. Company B: its admin (user_b).
-- =============================================================================

BEGIN;
SELECT plan(53);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('14500000-0000-0000-0000-000000000001'::uuid, 'm1_145@test.local'),
    ('14500000-0000-0000-0000-000000000002'::uuid, 'm2_145@test.local'),
    ('14500000-0000-0000-0000-000000000003'::uuid, 'pm_145@test.local'),
    ('14500000-0000-0000-0000-000000000004'::uuid, 'rv_145@test.local'),
    ('14500000-0000-0000-0000-000000000005'::uuid, 'mb_145@test.local'),
    ('14500000-0000-0000-0000-000000000006'::uuid, 'bu_145@test.local')) u(id, email)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', '14500000-0000-0000-0000-000000000001', 'manager', 't145_m1', 'Sam', true),
  ('11111111-1111-1111-1111-111111111111', '14500000-0000-0000-0000-000000000002', 'manager', 't145_m2', 'Lee', true),
  ('11111111-1111-1111-1111-111111111111', '14500000-0000-0000-0000-000000000003', 'user', 't145_pm', 'Kim', true),
  ('11111111-1111-1111-1111-111111111111', '14500000-0000-0000-0000-000000000004', 'user', 't145_rv', 'Dana', true),
  ('11111111-1111-1111-1111-111111111111', '14500000-0000-0000-0000-000000000005', 'user', 't145_mb', 'MB', true),
  ('11111111-1111-1111-1111-111111111111', '14500000-0000-0000-0000-000000000006', 'user', 't145_bu', 'BU', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;
-- Made with no signed-in person; seats given explicitly. P1 to P3 carry the old Budget amount for the copy.
INSERT INTO public.projects (id, workspace_id, title, created_by, is_private, personal_owner_id, budget_total) VALUES
  ('b1450000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Billboard', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, NULL),
  ('b1450000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'Personal space', '14500000-0000-0000-0000-000000000006', true, '14500000-0000-0000-0000-000000000006', NULL),
  ('b1450000-0000-0000-0000-000000000011', '11111111-1111-1111-1111-111111111111', 'P1', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 50000),
  ('b1450000-0000-0000-0000-000000000012', '11111111-1111-1111-1111-111111111111', 'P2', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 70000),
  ('b1450000-0000-0000-0000-000000000013', '11111111-1111-1111-1111-111111111111', 'P3', '14500000-0000-0000-0000-000000000006', true, NULL, 1234.5);
INSERT INTO public.project_members (project_id, user_id, workspace_id, project_role) VALUES
  ('b1450000-0000-0000-0000-000000000001', '14500000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1450000-0000-0000-0000-000000000001', '14500000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1450000-0000-0000-0000-000000000001', '14500000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'reviewer'),
  ('b1450000-0000-0000-0000-000000000001', '14500000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1450000-0000-0000-0000-000000000003', '14500000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'manager');

CREATE FUNCTION public.t145_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"service_role"}' ELSE
    json_build_object('sub', p_user, 'role', 'authenticated',
      'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text END, true);
END;
$f$;
CREATE FUNCTION public.t145_err(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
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
CREATE FUNCTION public.t145_rows(p_sql text) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  EXECUTE p_sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$f$;
-- How many rows of a table a person reads for Billboard.
CREATE FUNCTION public.t145_sees(p_user uuid, p_role text, p_table text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  PERFORM public.t145_as(p_user, p_role, p_ws);
  EXECUTE format('SELECT count(*) FROM public.%I WHERE project_id = %L', p_table, 'b1450000-0000-0000-0000-000000000001') INTO n;
  RETURN n;
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t145_as(uuid, text, uuid), public.t145_err(text), public.t145_rows(text),
                          public.t145_sees(uuid, text, text, uuid) TO authenticated;

-- Billboard's deal, a payment and a link, made by the admin.
SELECT public.t145_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
INSERT INTO public.project_deals (id, project_id, bid_budget, award_chance) VALUES
  ('d1450000-0000-0000-0000-000000000001', 'b1450000-0000-0000-0000-000000000001', 80000, 60);
INSERT INTO public.project_payments (id, project_id, label, amount, due) VALUES
  ('d1450000-0000-0000-0000-000000000002', 'b1450000-0000-0000-0000-000000000001', 'Upfront', 25000, '2026-12-31');
INSERT INTO public.project_links (id, project_id, label, url) VALUES
  ('d1450000-0000-0000-0000-000000000003', 'b1450000-0000-0000-0000-000000000001', 'Brief', 'https://acme.test/brief');

-- ── A. Structure ────────────────────────────────────────────────────────────
SELECT ok((SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
            WHERE oid IN ('public.project_deals'::regclass, 'public.project_payments'::regclass, 'public.project_links'::regclass)),
  'A1 row security is forced on the three tables');
SELECT is((SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public'
            AND tablename IN ('project_deals', 'project_payments', 'project_links')
            AND position('projects p' IN COALESCE(qual, '') || COALESCE(with_check, '')) > 0), 12,
  'A2 twelve policies, each with the project hop');
SELECT ok(NOT has_table_privilege('anon', 'public.project_deals', 'SELECT')
          AND NOT has_column_privilege('authenticated', 'public.project_deals', 'workspace_id', 'INSERT')
          AND NOT has_column_privilege('authenticated', 'public.project_deals', 'project_id', 'UPDATE')
          AND has_column_privilege('authenticated', 'public.project_deals', 'actual_budget', 'UPDATE')
          AND NOT has_column_privilege('authenticated', 'public.project_payments', 'created_by', 'INSERT'),
  'A3 a client writes the figures, never the company, the project of an existing row, or the stamps');
SELECT ok(NOT has_function_privilege('authenticated', 'public.copy_budget_totals_to_deals()', 'EXECUTE')
          AND has_function_privilege('service_role', 'public.copy_budget_totals_to_deals()', 'EXECUTE'),
  'A4 the copy is the server''s');

-- ── B. Who reads a deal ─────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT is(public.t145_sees('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', 'project_deals'), 1, 'B1 the admin reads Billboard''s deal');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000001', 'manager', 'project_deals'), 1, 'B2 a company manager who manages it does');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000002', 'manager', 'project_deals'), 0, 'B3 a company manager who does not, does not');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000003', 'user', 'project_deals'), 1, 'B4 its manager, a basic user company-wide, does');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000004', 'user', 'project_deals'), 0, 'B5 a reviewer does not');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000005', 'user', 'project_deals'), 0, 'B6 a member seat does not');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000006', 'user', 'project_deals'), 0, 'B7 a basic user does not');
SELECT is(public.t145_sees('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', 'project_deals', '22222222-2222-2222-2222-222222222222'), 0,
  'B8 another company''s admin does not');

-- ── C. Who writes a deal ────────────────────────────────────────────────────
SELECT public.t145_as('14500000-0000-0000-0000-000000000003', 'user');
-- PostgREST's upsert (supabase-js .upsert(..., { onConflict: 'project_id' })) sets every column it was sent, the key
-- included; no one may change a deal's project, so it is refused whether or not the row exists. Callers save
-- update-then-insert (CONTRACT_DATA 5.3): C2, C12 to C14.
SELECT is(public.t145_err($$INSERT INTO public.project_deals (project_id, bid_budget, actual_budget) VALUES ('b1450000-0000-0000-0000-000000000001', 90000, 95000)
          ON CONFLICT (project_id) DO UPDATE SET project_id = EXCLUDED.project_id, bid_budget = EXCLUDED.bid_budget, actual_budget = EXCLUDED.actual_budget RETURNING id$$), '42501',
  'C1 PostgREST''s upsert on the project, which also sets project_id, is refused: a deal never moves');
SELECT is(public.t145_rows($$UPDATE public.project_deals SET bid_budget = 90000, actual_budget = 95000 WHERE project_id = 'b1450000-0000-0000-0000-000000000001' RETURNING id$$), 1,
  'C2 its manager saves the two numbers update-then-insert: the UPDATE lands on the deal there');
RESET ROLE;
SELECT is((SELECT bid_budget::text || '/' || actual_budget::text FROM public.project_deals WHERE project_id = 'b1450000-0000-0000-0000-000000000001'),
  '90000.00/95000.00', 'C3 both numbers are kept as typed');
SET LOCAL ROLE authenticated;
SELECT public.t145_as('14500000-0000-0000-0000-000000000005', 'user');
SELECT is(public.t145_rows($$UPDATE public.project_deals SET bid_budget = 1 WHERE project_id = 'b1450000-0000-0000-0000-000000000001'$$), 0,
  'C4 a member seat changes nothing');
SELECT public.t145_as('14500000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t145_rows($$UPDATE public.project_deals SET bid_budget = 1 WHERE project_id = 'b1450000-0000-0000-0000-000000000001'$$), 0,
  'C5 a company manager who does not manage it changes nothing');
SELECT public.t145_as('14500000-0000-0000-0000-000000000004', 'user');
SELECT is(public.t145_err($$INSERT INTO public.project_deals (project_id, bid_budget) VALUES ('b1450000-0000-0000-0000-000000000011', 1)$$), '42501',
  'C6 a reviewer makes no deal');
SELECT public.t145_as('14500000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t145_err($$UPDATE public.project_deals SET bid_budget = -1 WHERE project_id = 'b1450000-0000-0000-0000-000000000001'$$), '23514',
  'C7 a figure is never below zero');
SELECT is(public.t145_err($$UPDATE public.project_deals SET award_chance = 101 WHERE project_id = 'b1450000-0000-0000-0000-000000000001'$$), '23514',
  'C8 the award chance is a percentage');
SELECT public.t145_as('14500000-0000-0000-0000-000000000006', 'user');
SELECT is(public.t145_err($$INSERT INTO public.project_deals (project_id, bid_budget) VALUES ('b1450000-0000-0000-0000-000000000003', 10)$$), '42501',
  'C9 a personal space has no deal');
SELECT public.t145_as('14500000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t145_err($$INSERT INTO public.project_deals (project_id, workspace_id) VALUES ('b1450000-0000-0000-0000-000000000011', '22222222-2222-2222-2222-222222222222')$$), '42501',
  'C10 nobody names the company');
SELECT is(public.t145_rows($$DELETE FROM public.project_deals WHERE project_id = 'b1450000-0000-0000-0000-000000000001'$$), 1,
  'C11 its manager may remove the deal (Undo puts it back from history)');
-- Update-then-insert where there is no deal yet: P2, by the admin (G keeps the bid it types).
SELECT public.t145_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t145_rows($$UPDATE public.project_deals SET bid_budget = 65000 WHERE project_id = 'b1450000-0000-0000-0000-000000000012' RETURNING id$$), 0,
  'C12 update-then-insert, P2 with no deal yet: the UPDATE changes no row...');
SELECT is(public.t145_rows($$INSERT INTO public.project_deals (project_id, bid_budget) VALUES ('b1450000-0000-0000-0000-000000000012', 65000) RETURNING id$$), 1,
  'C13 ...so the INSERT makes the deal');
SELECT is(public.t145_err($$INSERT INTO public.project_deals (project_id, bid_budget) VALUES ('b1450000-0000-0000-0000-000000000012', 65000)$$), '23505',
  'C14 an INSERT that finds the deal made meanwhile is a duplicate (23505): the caller updates once more');
SELECT public.t145_as('14500000-0000-0000-0000-000000000003', 'user');

-- ── D. Payments ─────────────────────────────────────────────────────────────
SELECT is(public.t145_rows($$INSERT INTO public.project_payments (project_id, label, amount, due, invoiced_on) VALUES ('b1450000-0000-0000-0000-000000000001', 'Final', 55000, '2027-03-01', '2027-02-01')$$), 1,
  'D1 its manager adds a payment');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000001', 'manager', 'project_payments'), 2, 'D2 a company manager who manages it reads both');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000002', 'manager', 'project_payments'), 0, 'D3 a company manager who does not reads none');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000004', 'user', 'project_payments'), 0, 'D4 a reviewer reads none');
SELECT public.t145_as('14500000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t145_err($$INSERT INTO public.project_payments (project_id, amount) VALUES ('b1450000-0000-0000-0000-000000000001', -5)$$), '23514',
  'D5 an amount is never below zero');
SELECT is(public.t145_rows($$DELETE FROM public.project_payments WHERE id = 'd1450000-0000-0000-0000-000000000002'$$), 1,
  'D6 removing a payment is an ordinary delete');
SELECT public.t145_as('14500000-0000-0000-0000-000000000006', 'user');
SELECT is(public.t145_err($$INSERT INTO public.project_payments (project_id, amount) VALUES ('b1450000-0000-0000-0000-000000000003', 5)$$), '42501',
  'D7 a personal space has no payments');

-- ── E. Links ────────────────────────────────────────────────────────────────
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000005', 'user', 'project_links'), 1, 'E1 a member seat reads the project''s links');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000004', 'user', 'project_links'), 1, 'E2 a reviewer does');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000006', 'user', 'project_links'), 1, 'E3 anyone who can open the project does');
SELECT is(public.t145_sees('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', 'project_links', '22222222-2222-2222-2222-222222222222'), 0,
  'E4 another company does not');
SELECT public.t145_as('14500000-0000-0000-0000-000000000005', 'user');
SELECT is(public.t145_err($$INSERT INTO public.project_links (project_id, url) VALUES ('b1450000-0000-0000-0000-000000000001', 'https://acme.test/x')$$), '42501',
  'E5 a member seat adds none');
SELECT is(public.t145_rows($$DELETE FROM public.project_links WHERE id = 'd1450000-0000-0000-0000-000000000003'$$), 0,
  'E6 nor removes one');
SELECT public.t145_as('14500000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t145_rows($$INSERT INTO public.project_links (project_id, label, url) VALUES ('b1450000-0000-0000-0000-000000000001', 'Deck', 'https://acme.test/deck')$$), 1,
  'E7 its manager adds one');

-- ── F. A stage brings its deal row ──────────────────────────────────────────
SELECT is(public.t145_rows($$UPDATE public.projects SET sales_stage = 'discovery' WHERE id = 'b1450000-0000-0000-0000-000000000001'$$), 1,
  'F1 its manager gives Billboard a stage (its deal was removed in C11)');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000003', 'user', 'project_deals'), 1, 'F2 and Billboard has its deal row again, empty');
SELECT public.t145_as('14500000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t145_rows($$UPDATE public.projects SET sales_stage = 'bidding' WHERE id = 'b1450000-0000-0000-0000-000000000001'$$), 1,
  'F3 a later stage...');
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000003', 'user', 'project_deals'), 1, 'F4 ...makes no second deal');

-- ── G. The copy ─────────────────────────────────────────────────────────────
RESET ROLE;
SELECT public.t145_as(NULL, NULL);
SET LOCAL ROLE service_role;
SELECT is(public.copy_budget_totals_to_deals(), 2, 'G1 the server runs the copy: two deals filled (P1 made, P3 made; P2''s typed bid kept)');
RESET ROLE;
SELECT is((SELECT string_agg(p.title || '=' || COALESCE(d.bid_budget::text, 'none'), ',' ORDER BY p.title)
             FROM public.projects p LEFT JOIN public.project_deals d ON d.project_id = p.id
            WHERE p.id IN ('b1450000-0000-0000-0000-000000000011', 'b1450000-0000-0000-0000-000000000012', 'b1450000-0000-0000-0000-000000000013')),
  'P1=50000.00,P2=65000.00,P3=1234.50', 'G2 each amount became its deal''s bid budget, a private project''s included; a typed bid budget was kept');
SELECT is((SELECT string_agg(budget_total::text, ',' ORDER BY title) FROM public.projects
            WHERE id IN ('b1450000-0000-0000-0000-000000000011', 'b1450000-0000-0000-0000-000000000012', 'b1450000-0000-0000-0000-000000000013')),
  '50000.00,70000.00,1234.50', 'G3 and no project row changed');
SET LOCAL ROLE service_role;
SELECT is(public.copy_budget_totals_to_deals(), 0, 'G4 run again, it changes nothing');
RESET ROLE;

-- ── H. History ──────────────────────────────────────────────────────────────
SELECT is((SELECT string_agg(action || ':' || is_financial::text || ':' || COALESCE(via, ''), ',' ORDER BY id) FROM public.edit_history
            WHERE entity_type = 'project_payments' AND entity_id = 'd1450000-0000-0000-0000-000000000002'),
  'create:true:app,delete:true:app', 'H1 a payment''s history is money, and its removal is kept for Undo');

-- ── I. Failing controls ─────────────────────────────────────────────────────
ALTER POLICY project_deals_select ON public.project_deals USING (
  workspace_id = public.current_workspace_id() AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_deals.project_id));
SET LOCAL ROLE authenticated;
SELECT is(public.t145_sees('14500000-0000-0000-0000-000000000005', 'user', 'project_deals'), 1,
  'I1 control: without the money rule a member seat reads the deal (B6 would fail)');
RESET ROLE;
ALTER POLICY project_links_insert ON public.project_links WITH CHECK (
  workspace_id = public.current_workspace_id() AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_links.project_id));
SET LOCAL ROLE authenticated;
SELECT public.t145_as('14500000-0000-0000-0000-000000000005', 'user');
SELECT is(public.t145_err($$INSERT INTO public.project_links (project_id, url) VALUES ('b1450000-0000-0000-0000-000000000001', 'https://acme.test/x')$$), 'no refusal',
  'I2 control: without the money rule on a link''s write a member seat adds one (E5 would fail)');
RESET ROLE;
DROP TRIGGER trg_project_deals_personal_guard ON public.project_deals;
SET LOCAL ROLE authenticated;
SELECT public.t145_as('14500000-0000-0000-0000-000000000006', 'user');
SELECT is(public.t145_err($$INSERT INTO public.project_deals (project_id, bid_budget) VALUES ('b1450000-0000-0000-0000-000000000003', 10)$$), 'no refusal',
  'I3 control: without the personal guard a personal space gets a deal (C8 would fail)');
RESET ROLE;
DROP TRIGGER trg_projects_stage_deal_row ON public.projects;
SELECT public.t145_as(NULL, NULL);
DELETE FROM public.project_deals WHERE project_id = 'b1450000-0000-0000-0000-000000000011';
UPDATE public.projects SET sales_stage = 'discovery' WHERE id = 'b1450000-0000-0000-0000-000000000011';
SELECT is((SELECT count(*)::int FROM public.project_deals WHERE project_id = 'b1450000-0000-0000-0000-000000000011'), 0,
  'I4 control: without the stage trigger a project with a stage has no deal (F2 would fail)');

SELECT * FROM finish();
ROLLBACK;
