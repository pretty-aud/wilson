-- =============================================================================
-- 141_sales_gates.sql — the assistant, clients and Pipeline, step A (0139): who may see sales data.
--
-- A. Structure: five functions, each definer or invoker as planned, search_path pinned, executable by authenticated
--    and by no other client role.
-- B. is_live_workspace_admin_or_manager reads the live row, about the caller only.
-- C. The deal and notes gates ARE the money rule (can_access_project_money), never NULL, cell by cell and swept.
-- D. can_open_pipeline: admins and company managers by the live row, and the manager seat of a live project the
--    caller can see; nobody else.
-- E. project_access_verdict: the caller's own standing, and nothing about a project they cannot open.
-- F. Failing controls: each clause above, removed, turns its probe (planted in this rolled-back transaction).
--
-- The cast, company A: admin (user_a); M1 company manager with the manager seat on Billboard; M2 company manager
-- with no seat on Billboard, creator and manager of Private; PM basic user with the manager seat on Billboard; RV
-- reviewer seat; MB member seat; BU basic user with no seat, owner of a personal space; DM a token that still says
-- manager over a row that says user; DA a company manager whose row is inactive, with a manager seat on Billboard;
-- PV a manager seat on Private only (cannot see it); TR a manager seat on a trashed project only; DAD a token that
-- still says admin over a row that says user. Company B: its admin (user_b).
-- =============================================================================

BEGIN;
SELECT plan(63);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('14100000-0000-0000-0000-000000000001'::uuid, 'm1@test.local'),
    ('14100000-0000-0000-0000-000000000002'::uuid, 'm2@test.local'),
    ('14100000-0000-0000-0000-000000000003'::uuid, 'pm@test.local'),
    ('14100000-0000-0000-0000-000000000004'::uuid, 'rv@test.local'),
    ('14100000-0000-0000-0000-000000000005'::uuid, 'mb@test.local'),
    ('14100000-0000-0000-0000-000000000006'::uuid, 'bu@test.local'),
    ('14100000-0000-0000-0000-000000000007'::uuid, 'dm@test.local'),
    ('14100000-0000-0000-0000-000000000008'::uuid, 'da@test.local'),
    ('14100000-0000-0000-0000-000000000009'::uuid, 'pv@test.local'),
    ('14100000-0000-0000-0000-00000000000a'::uuid, 'tr@test.local'),
    ('14100000-0000-0000-0000-00000000000b'::uuid, 'dad@test.local')) u(id, email)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', '14100000-0000-0000-0000-000000000001', 'manager', 't141_m1', 'Sam', true),
  ('11111111-1111-1111-1111-111111111111', '14100000-0000-0000-0000-000000000002', 'manager', 't141_m2', 'Lee', true),
  ('11111111-1111-1111-1111-111111111111', '14100000-0000-0000-0000-000000000003', 'user', 't141_pm', 'Kim', true),
  ('11111111-1111-1111-1111-111111111111', '14100000-0000-0000-0000-000000000004', 'user', 't141_rv', 'Dana', true),
  ('11111111-1111-1111-1111-111111111111', '14100000-0000-0000-0000-000000000005', 'user', 't141_mb', 'MB', true),
  ('11111111-1111-1111-1111-111111111111', '14100000-0000-0000-0000-000000000006', 'user', 't141_bu', 'BU', true),
  ('11111111-1111-1111-1111-111111111111', '14100000-0000-0000-0000-000000000007', 'user', 't141_dm', 'DM', true),
  ('11111111-1111-1111-1111-111111111111', '14100000-0000-0000-0000-000000000008', 'manager', 't141_da', 'DA', true),
  ('11111111-1111-1111-1111-111111111111', '14100000-0000-0000-0000-000000000009', 'user', 't141_pv', 'PV', true),
  ('11111111-1111-1111-1111-111111111111', '14100000-0000-0000-0000-00000000000a', 'user', 't141_tr', 'TR', true),
  ('11111111-1111-1111-1111-111111111111', '14100000-0000-0000-0000-00000000000b', 'user', 't141_dad', 'DAD', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;

-- Projects made with no signed-in person, so nobody is seated by the auto-staffing trigger (0020).
-- Zenith is tests.rls_setup's Project A: in company A, nobody seated.
INSERT INTO public.projects (id, workspace_id, title, created_by, is_private, personal_owner_id) VALUES
  ('b1410000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Billboard', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL),
  ('b1410000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Private', '14100000-0000-0000-0000-000000000002', true, NULL),
  ('b1410000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'Personal space', '14100000-0000-0000-0000-000000000006', true, '14100000-0000-0000-0000-000000000006'),
  ('b1410000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'Trashed', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL);
INSERT INTO public.project_members (project_id, user_id, workspace_id, project_role) VALUES
  ('b1410000-0000-0000-0000-000000000001', '14100000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1410000-0000-0000-0000-000000000001', '14100000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1410000-0000-0000-0000-000000000001', '14100000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'reviewer'),
  ('b1410000-0000-0000-0000-000000000001', '14100000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1410000-0000-0000-0000-000000000001', '14100000-0000-0000-0000-000000000008', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1410000-0000-0000-0000-000000000002', '14100000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1410000-0000-0000-0000-000000000002', '14100000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1410000-0000-0000-0000-000000000003', '14100000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1410000-0000-0000-0000-000000000004', '14100000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', 'manager');
UPDATE public.projects SET deleted_at = now() WHERE id = 'b1410000-0000-0000-0000-000000000004';
-- DA leaves once seated; DM and DAD keep the old word in their tokens (the helpers below).
UPDATE public.workspace_members SET is_active = false
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111' AND user_id = '14100000-0000-0000-0000-000000000008';

-- One answer of one gate, as one person, in a fresh statement (claims set here, the function run by EXECUTE).
CREATE FUNCTION public.t141_gate(p_user uuid, p_role text, p_fn text, p_arg uuid DEFAULT NULL,
                                 p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS text LANGUAGE plpgsql VOLATILE AS $f$
DECLARE
  r boolean;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"anon"}' ELSE
    json_build_object('sub', p_user, 'role', 'authenticated',
      'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text END, true);
  IF p_fn = 'can_open_pipeline' THEN
    EXECUTE 'SELECT public.can_open_pipeline()' INTO r;
  ELSE
    EXECUTE format('SELECT public.%I($1)', p_fn) INTO r USING p_arg;
  END IF;
  RETURN COALESCE(r::text, 'null');
END;
$f$;
CREATE FUNCTION public.t141_verdict(p_user uuid, p_role text, p_project uuid,
                                    p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS text LANGUAGE plpgsql VOLATILE AS $f$
DECLARE
  r text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text, true);
  EXECUTE 'SELECT row(v.company_role, v.seat, v.is_staffed, v.can_open, v.can_write, v.can_write_items, v.can_comment, v.can_manage_roster,
                      v.can_access_money, v.can_access_deal, v.can_access_notes, v.is_private, v.is_creator,
                      v.is_personal_space)::text
             FROM public.project_access_verdict($1) v' INTO r USING p_project;
  RETURN r;
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t141_gate(uuid, text, text, uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.t141_verdict(uuid, text, uuid, uuid) TO authenticated;

-- ── A. Structure ────────────────────────────────────────────────────────────
SELECT is((SELECT count(*)::int FROM pg_proc p
            WHERE p.oid IN ('public.is_live_workspace_admin_or_manager(uuid)'::regprocedure,
                            'public.can_open_pipeline()'::regprocedure)
              AND p.prosecdef AND 'search_path=public' = ANY (p.proconfig)), 2,
  'the two that read rows the caller may not are definers, search_path pinned');
SELECT is((SELECT count(*)::int FROM pg_proc p
            WHERE p.oid IN ('public.can_access_project_deal(uuid)'::regprocedure,
                            'public.can_access_project_notes(uuid)'::regprocedure,
                            'public.project_access_verdict(uuid)'::regprocedure)
              AND NOT p.prosecdef AND 'search_path=public' = ANY (p.proconfig)), 3,
  'the deal gate, the notes gate and the verdict run as the caller, search_path pinned');
SELECT is((SELECT count(*)::int FROM unnest(ARRAY[
              'public.is_live_workspace_admin_or_manager(uuid)', 'public.can_access_project_deal(uuid)',
              'public.can_access_project_notes(uuid)', 'public.can_open_pipeline()',
              'public.project_access_verdict(uuid)']) f
            WHERE has_function_privilege('authenticated', f, 'EXECUTE')
              AND NOT has_function_privilege('anon', f, 'EXECUTE')
              AND NOT EXISTS (SELECT 1 FROM pg_proc, aclexplode(COALESCE(proacl, acldefault('f', proowner))) a
                               WHERE pg_proc.oid = f::regprocedure AND a.grantee = 0)), 5,
  'each is executable by authenticated, and by neither anon nor PUBLIC');

SET LOCAL ROLE authenticated;

-- ── B. is_live_workspace_admin_or_manager ───────────────────────────────────
SELECT is(public.t141_gate('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', 'is_live_workspace_admin_or_manager', '11111111-1111-1111-1111-111111111111'), 'true', 'B1 an admin, by the row');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000001', 'manager', 'is_live_workspace_admin_or_manager', '11111111-1111-1111-1111-111111111111'), 'true', 'B2 a company manager, by the row');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000003', 'user', 'is_live_workspace_admin_or_manager', '11111111-1111-1111-1111-111111111111'), 'false', 'B3 a basic user with a manager seat is not a company manager');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000007', 'manager', 'is_live_workspace_admin_or_manager', '11111111-1111-1111-1111-111111111111'), 'false', 'B4 a token that still says manager over a row that says user: no');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000008', 'manager', 'is_live_workspace_admin_or_manager', '11111111-1111-1111-1111-111111111111'), 'false', 'B5 a manager whose row is inactive: no');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000001', 'manager', 'is_live_workspace_admin_or_manager', '22222222-2222-2222-2222-222222222222'), 'false', 'B6 about another company: no');

-- ── C. The deal and notes gates are the money rule ──────────────────────────
SELECT is(public.t141_gate('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'true', 'C1 Billboard: the admin');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000001', 'manager', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'true', 'C2 Billboard: a company manager who manages it');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000002', 'manager', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'false', 'C3 Billboard: a company manager who does not manage it');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000003', 'user', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'true', 'C4 Billboard: its manager, a basic user company-wide');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000004', 'user', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'false', 'C5 Billboard: a reviewer seat');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000005', 'user', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'false', 'C6 Billboard: a member seat');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000006', 'user', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'false', 'C7 Billboard: no seat (false, not NULL)');
SELECT is(public.t141_gate('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222'), 'false', 'C8 Billboard: an admin of another company');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000008', 'manager', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'false', 'C9 Billboard: a manager seat whose membership is inactive');
SELECT is(public.t141_gate(NULL, NULL, 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'false', 'C10 Billboard: nobody signed in');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000001', 'manager', 'can_access_project_deal', 'aaaa1111-0000-0000-0000-000000000001'), 'false', 'C11 Zenith (nobody seated): a company manager sees no money of it');
SELECT is(public.t141_gate('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', 'can_access_project_deal', 'aaaa1111-0000-0000-0000-000000000001'), 'true', 'C12 Zenith: the admin does');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000002', 'manager', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000002'), 'true', 'C13 Private: its creator and manager');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000009', 'user', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000002'), 'false', 'C14 Private: a manager seat that cannot see the project');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000003', 'user', 'can_access_project_notes', 'b1410000-0000-0000-0000-000000000001'), 'true', 'C15 notes, Billboard: its manager');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000004', 'user', 'can_access_project_notes', 'b1410000-0000-0000-0000-000000000001'), 'false', 'C16 notes, Billboard: a reviewer never (her answer Q7)');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000002', 'manager', 'can_access_project_notes', 'b1410000-0000-0000-0000-000000000001'), 'false', 'C17 notes, Billboard: a company manager who does not manage it');
-- The sweep: every person, every project, both gates equal COALESCE(can_access_project_money, false), never NULL.
SELECT is((
  SELECT count(*)::int
    FROM (VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid, 'admin'),
                 ('14100000-0000-0000-0000-000000000001', 'manager'), ('14100000-0000-0000-0000-000000000002', 'manager'),
                 ('14100000-0000-0000-0000-000000000003', 'user'), ('14100000-0000-0000-0000-000000000004', 'user'),
                 ('14100000-0000-0000-0000-000000000005', 'user'), ('14100000-0000-0000-0000-000000000006', 'user'),
                 ('14100000-0000-0000-0000-000000000007', 'manager'), ('14100000-0000-0000-0000-000000000008', 'manager'),
                 ('14100000-0000-0000-0000-000000000009', 'user'), ('14100000-0000-0000-0000-00000000000a', 'user'),
                 ('14100000-0000-0000-0000-00000000000b', 'admin')) c(u, r)
   CROSS JOIN (VALUES ('b1410000-0000-0000-0000-000000000001'::uuid), ('b1410000-0000-0000-0000-000000000002'),
                      ('b1410000-0000-0000-0000-000000000003'), ('b1410000-0000-0000-0000-000000000004'),
                      ('aaaa1111-0000-0000-0000-000000000001'), ('bbbb2222-0000-0000-0000-000000000001'),
                      ('00000000-0000-0000-0000-00000000dead')) pr(p)
   WHERE public.t141_gate(c.u, c.r, 'can_access_project_deal', pr.p) <> public.t141_gate(c.u, c.r, 'can_access_project_money', pr.p)
              AND NOT (public.t141_gate(c.u, c.r, 'can_access_project_money', pr.p) = 'null'
                       AND public.t141_gate(c.u, c.r, 'can_access_project_deal', pr.p) = 'false')
      OR public.t141_gate(c.u, c.r, 'can_access_project_notes', pr.p) <> public.t141_gate(c.u, c.r, 'can_access_project_deal', pr.p)
      OR public.t141_gate(c.u, c.r, 'can_access_project_deal', pr.p) = 'null'), 0,
  'C18 the sweep: 12 people x 7 projects, the deal and notes gates are the money rule and never NULL');
SELECT is(public.t141_gate('14100000-0000-0000-0000-00000000000b', 'admin', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'true',
  'C19 a token that still says admin passes, exactly as the budget does today (the money rule reads the token)');

-- ── D. can_open_pipeline ────────────────────────────────────────────────────
SELECT is(public.t141_gate('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', 'can_open_pipeline'), 'true', 'D1 an admin');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000001', 'manager', 'can_open_pipeline'), 'true', 'D2 a company manager who manages a project');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000002', 'manager', 'can_open_pipeline'), 'true', 'D3 a company manager (sees an empty tab where they manage nothing)');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000003', 'user', 'can_open_pipeline'), 'true', 'D4 a basic user with a manager seat');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000004', 'user', 'can_open_pipeline'), 'false', 'D5 a reviewer seat only');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000005', 'user', 'can_open_pipeline'), 'false', 'D6 a member seat only');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000006', 'user', 'can_open_pipeline'), 'false', 'D7 the owner''s seat on a personal space does not count');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000007', 'manager', 'can_open_pipeline'), 'false', 'D8 a token that still says manager over a row that says user');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000008', 'manager', 'can_open_pipeline'), 'false', 'D9 an inactive company manager with a manager seat');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000009', 'user', 'can_open_pipeline'), 'false', 'D10 a manager seat only on a private project the caller cannot see');
SELECT is(public.t141_gate('14100000-0000-0000-0000-00000000000a', 'user', 'can_open_pipeline'), 'false', 'D11 a manager seat only on a trashed project');
SELECT is(public.t141_gate('14100000-0000-0000-0000-00000000000b', 'admin', 'can_open_pipeline'), 'false', 'D12 a token that still says admin over a row that says user, with no seat');
SELECT is(public.t141_gate('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', 'can_open_pipeline', NULL, '22222222-2222-2222-2222-222222222222'), 'true', 'D13 the other company''s admin, in their own company');
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000001', 'manager', 'can_open_pipeline', NULL, '22222222-2222-2222-2222-222222222222'), 'false', 'D14 a token naming a company the caller is not a member of');
SELECT is(public.t141_gate(NULL, NULL, 'can_open_pipeline'), 'false', 'D15 nobody signed in');

-- ── E. project_access_verdict ───────────────────────────────────────────────
SELECT is(public.t141_verdict('14100000-0000-0000-0000-000000000003', 'user', 'b1410000-0000-0000-0000-000000000001'),
  '(user,manager,t,t,t,t,t,t,t,t,t,f,f,f)', 'E1 Billboard''s manager, a basic user company-wide');
-- A reviewer's write, item-write and comment columns are the helpers' own answers (build 6 changes what a
-- reviewer may write; the verdict follows can_write_production_items once it exists, can_write_project until then).
SELECT is(public.t141_verdict('14100000-0000-0000-0000-000000000004', 'user', 'b1410000-0000-0000-0000-000000000001'),
  '(user,reviewer,t,t,'
    || left(public.t141_gate('14100000-0000-0000-0000-000000000004', 'user', 'can_write_project', 'b1410000-0000-0000-0000-000000000001'), 1) || ','
    || left(public.t141_gate('14100000-0000-0000-0000-000000000004', 'user',
              CASE WHEN to_regprocedure('public.can_write_production_items(uuid)') IS NOT NULL
                   THEN 'can_write_production_items' ELSE 'can_write_project' END,
              'b1410000-0000-0000-0000-000000000001'), 1) || ','
    || left(public.t141_gate('14100000-0000-0000-0000-000000000004', 'user', 'can_comment_project', 'b1410000-0000-0000-0000-000000000001'), 1)
    || ',f,f,f,f,f,f,f)',
  'E2 a reviewer: opens; writes and comments as the helpers say; no money, no notes');
SELECT is(public.t141_verdict('14100000-0000-0000-0000-000000000001', 'manager', 'b1410000-0000-0000-0000-000000000001'),
  '(manager,manager,t,t,t,t,t,t,t,t,t,f,f,f)', 'E3 a company manager who manages it');
SELECT is(public.t141_verdict('14100000-0000-0000-0000-000000000002', 'manager', 'b1410000-0000-0000-0000-000000000001'),
  '(manager,,t,t,t,t,t,t,f,f,f,f,f,f)', 'E4 a company manager who does not: writes and staffs, sees no money');
SELECT is(public.t141_verdict('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', 'aaaa1111-0000-0000-0000-000000000001'),
  '(admin,,f,t,t,t,t,t,t,t,t,f,t,f)', 'E5 the admin on Zenith, which they made: nobody seated');
SELECT is(public.t141_verdict('14100000-0000-0000-0000-000000000002', 'manager', 'b1410000-0000-0000-0000-000000000002'),
  '(manager,manager,t,t,t,t,t,t,t,t,t,t,t,f)', 'E6 Private, as its creator');
SELECT is(public.t141_verdict('14100000-0000-0000-0000-000000000006', 'user', 'b1410000-0000-0000-0000-000000000003'),
  '(user,manager,t,t,t,t,t,f,t,t,t,t,t,t)', 'E7 a personal space, as its owner');
SELECT is(public.t141_verdict('14100000-0000-0000-0000-000000000006', 'user', 'b1410000-0000-0000-0000-000000000002'),
  '(,,f,f,f,f,f,f,f,f,f,f,f,f)', 'E8 Private, as someone who cannot open it: nothing at all');
SELECT is(public.t141_verdict('14100000-0000-0000-0000-000000000006', 'user', '00000000-0000-0000-0000-00000000dead'),
  public.t141_verdict('14100000-0000-0000-0000-000000000006', 'user', 'b1410000-0000-0000-0000-000000000002'),
  'E9 and the same answer as for a project that does not exist (no oracle)');
SELECT is(public.t141_verdict('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', 'b1410000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222'),
  '(,,f,f,f,f,f,f,f,f,f,f,f,f)', 'E10 another company''s admin: nothing');
SELECT is(public.t141_verdict('14100000-0000-0000-0000-00000000000a', 'user', 'b1410000-0000-0000-0000-000000000004'),
  '(,,f,f,f,f,f,f,f,f,f,f,f,f)', 'E11 a trashed project, as its manager: cannot open it');

RESET ROLE;

-- ── F. Failing controls ─────────────────────────────────────────────────────
-- Each plants one clause's removal (rolled back with the suite) and shows the probe above that would turn red.
CREATE OR REPLACE FUNCTION public.is_live_workspace_admin_or_manager(ws uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ws IS NOT NULL AND auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.workspace_members wm
     WHERE wm.workspace_id = ws AND wm.user_id = auth.uid() AND wm.app_role IN ('admin', 'manager'));
$$;
SET LOCAL ROLE authenticated;
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000008', 'manager', 'is_live_workspace_admin_or_manager', '11111111-1111-1111-1111-111111111111'), 'true',
  'F1 control: without is_active, the inactive manager passes (B5 would fail)');
RESET ROLE;
-- Put the real body back before planting in can_open_pipeline, which calls it.
CREATE OR REPLACE FUNCTION public.is_live_workspace_admin_or_manager(ws uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ws IS NOT NULL AND auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.workspace_members wm
     WHERE wm.workspace_id = ws AND wm.user_id = auth.uid() AND wm.is_active AND wm.app_role IN ('admin', 'manager'));
$$;

-- can_open_pipeline, one clause at a time.
CREATE FUNCTION public.t141_plant_pipeline(p_drop text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE format($b$
    CREATE OR REPLACE FUNCTION public.can_open_pipeline() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $p$
      SELECT COALESCE(public.current_workspace_id() IS NOT NULL AND auth.uid() IS NOT NULL AND (
        %s
        OR ( %s AND EXISTS (
              SELECT 1 FROM public.project_members pm JOIN public.projects p ON p.id = pm.project_id
               WHERE pm.user_id = auth.uid() AND pm.project_role = 'manager'
                 AND p.workspace_id = public.current_workspace_id()
                 AND %s AND %s AND %s))), false);
    $p$ $b$,
    CASE WHEN p_drop = 'live' THEN $$public.current_app_role() IN ('admin', 'manager')$$
         ELSE 'public.is_live_workspace_admin_or_manager(public.current_workspace_id())' END,
    CASE WHEN p_drop = 'membership' THEN 'true' ELSE 'public.has_active_membership(public.current_workspace_id())' END,
    CASE WHEN p_drop = 'deleted' THEN 'true' ELSE 'p.deleted_at IS NULL' END,
    CASE WHEN p_drop = 'personal' THEN 'true' ELSE 'p.personal_owner_id IS NULL' END,
    CASE WHEN p_drop = 'privacy' THEN 'true' ELSE 'public.passes_project_privacy(p.id)' END);
END;
$f$;
SELECT public.t141_plant_pipeline('live');
SET LOCAL ROLE authenticated;
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000007', 'manager', 'can_open_pipeline'), 'true',
  'F2 control: reading the token instead of the row, the demoted manager passes (D8 would fail)');
RESET ROLE;
SELECT public.t141_plant_pipeline('membership');
SET LOCAL ROLE authenticated;
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000008', 'manager', 'can_open_pipeline'), 'true',
  'F3 control: without the membership test, an inactive member''s seat passes (D9 would fail)');
RESET ROLE;
SELECT public.t141_plant_pipeline('deleted');
SET LOCAL ROLE authenticated;
SELECT is(public.t141_gate('14100000-0000-0000-0000-00000000000a', 'user', 'can_open_pipeline'), 'true',
  'F4 control: without deleted_at, a seat on a trashed project passes (D11 would fail)');
RESET ROLE;
SELECT public.t141_plant_pipeline('personal');
SET LOCAL ROLE authenticated;
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000006', 'user', 'can_open_pipeline'), 'true',
  'F5 control: without personal_owner_id, a personal space''s owner passes (D7 would fail)');
RESET ROLE;
SELECT public.t141_plant_pipeline('privacy');
SET LOCAL ROLE authenticated;
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000009', 'user', 'can_open_pipeline'), 'true',
  'F6 control: without the privacy arm, a seat on a private project the caller cannot see passes (D10 would fail)');
RESET ROLE;

-- The deal gate: without COALESCE it answers NULL; with a company-manager arm it widens.
CREATE OR REPLACE FUNCTION public.can_access_project_deal(p_project uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT public.can_access_project_money(p_project);
$$;
SET LOCAL ROLE authenticated;
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000006', 'user', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'null',
  'F7 control: without COALESCE, a person with no seat gets NULL (C7 and the sweep would fail)');
RESET ROLE;
CREATE OR REPLACE FUNCTION public.can_access_project_deal(p_project uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT COALESCE(public.can_access_project_money(p_project), false)
      OR public.is_live_workspace_admin_or_manager(public.current_workspace_id());
$$;
SET LOCAL ROLE authenticated;
SELECT is(public.t141_gate('14100000-0000-0000-0000-000000000002', 'manager', 'can_access_project_deal', 'b1410000-0000-0000-0000-000000000001'), 'true',
  'F8 control: with a company-manager arm, the manager of nothing sees Billboard''s money (C3 would fail)');
RESET ROLE;

-- The verdict as a definer would answer for a project the caller cannot open.
ALTER FUNCTION public.project_access_verdict(uuid) SECURITY DEFINER;
SET LOCAL ROLE authenticated;
SELECT isnt(public.t141_verdict('14100000-0000-0000-0000-000000000006', 'user', 'b1410000-0000-0000-0000-000000000002'),
  '(,,f,f,f,f,f,f,f,f,f,f,f,f)', 'F9 control: as a definer the verdict opens Private for someone who cannot (E8 would fail)');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
