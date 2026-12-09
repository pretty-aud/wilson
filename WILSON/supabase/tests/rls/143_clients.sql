-- =============================================================================
-- 143_clients.sql — the assistant, clients and Pipeline, step C (0141): clients, their links, a project's client and
-- stage, the client Trash and the one-time button. client_links is COVERED_BY this suite.
--
-- A. Structure.            B. Who reads a client.        C. Who writes a client.
-- D. A client's links.     E. A project's client and stage (the guard, the name).
-- F. The Trash and the purge.  G. The one-time button.   I. Who reads a client's notes (the helper).
-- J. History.              K. Failing controls, planted in this rolled-back run.
--
-- The cast, company A: admin (user_a); M1 a company manager who manages Billboard; M2 a company manager who manages
-- nothing there and creates "Zenith Co"; PM a basic user with Billboard's manager seat; RV Billboard's reviewer; MB
-- Billboard's member seat; BU a basic user with no seat and a personal space. Company B: its admin (user_b).
-- =============================================================================

BEGIN;
SELECT plan(76);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('14300000-0000-0000-0000-000000000001'::uuid, 'm1_143@test.local'),
    ('14300000-0000-0000-0000-000000000002'::uuid, 'm2_143@test.local'),
    ('14300000-0000-0000-0000-000000000003'::uuid, 'pm_143@test.local'),
    ('14300000-0000-0000-0000-000000000004'::uuid, 'rv_143@test.local'),
    ('14300000-0000-0000-0000-000000000005'::uuid, 'mb_143@test.local'),
    ('14300000-0000-0000-0000-000000000006'::uuid, 'bu_143@test.local')) u(id, email)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', '14300000-0000-0000-0000-000000000001', 'manager', 't143_m1', 'Sam', true),
  ('11111111-1111-1111-1111-111111111111', '14300000-0000-0000-0000-000000000002', 'manager', 't143_m2', 'Lee', true),
  ('11111111-1111-1111-1111-111111111111', '14300000-0000-0000-0000-000000000003', 'user', 't143_pm', 'Kim', true),
  ('11111111-1111-1111-1111-111111111111', '14300000-0000-0000-0000-000000000004', 'user', 't143_rv', 'Dana', true),
  ('11111111-1111-1111-1111-111111111111', '14300000-0000-0000-0000-000000000005', 'user', 't143_mb', 'MB', true),
  ('11111111-1111-1111-1111-111111111111', '14300000-0000-0000-0000-000000000006', 'user', 't143_bu', 'BU', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;

-- Made with no signed-in person, so nobody is seated by the auto-staffing trigger; seats are given explicitly.
INSERT INTO public.projects (id, workspace_id, title, created_by, is_private, personal_owner_id, client_name) VALUES
  ('b1430000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Billboard', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, NULL),
  ('b1430000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Private', '14300000-0000-0000-0000-000000000002', true, NULL, 'Hidden Co'),
  ('b1430000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'Personal space', '14300000-0000-0000-0000-000000000006', true, '14300000-0000-0000-0000-000000000006', NULL),
  ('b1430000-0000-0000-0000-000000000011', '11111111-1111-1111-1111-111111111111', 'Z one', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 'Zenith'),
  ('b1430000-0000-0000-0000-000000000012', '11111111-1111-1111-1111-111111111111', 'Z two', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 'Zenith'),
  ('b1430000-0000-0000-0000-000000000013', '11111111-1111-1111-1111-111111111111', 'Z three', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 'ZENITH'),
  ('b1430000-0000-0000-0000-000000000014', '11111111-1111-1111-1111-111111111111', 'Z four', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL, 'zenith ');
INSERT INTO public.project_members (project_id, user_id, workspace_id, project_role) VALUES
  ('b1430000-0000-0000-0000-000000000001', '14300000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1430000-0000-0000-0000-000000000001', '14300000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1430000-0000-0000-0000-000000000001', '14300000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'reviewer'),
  ('b1430000-0000-0000-0000-000000000001', '14300000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1430000-0000-0000-0000-000000000002', '14300000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1430000-0000-0000-0000-000000000002', '14300000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1430000-0000-0000-0000-000000000003', '14300000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'manager');
-- Clients: Acme by the admin; Zenith Co by M2; Beta in company B.
INSERT INTO public.clients (id, workspace_id, name, created_by) VALUES
  ('c1430000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Acme', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  ('c1430000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Zenith Co', '14300000-0000-0000-0000-000000000002'),
  ('c1430000-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', 'Beta', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
UPDATE public.projects SET client_id = 'c1430000-0000-0000-0000-000000000001' WHERE id = 'b1430000-0000-0000-0000-000000000001';

CREATE FUNCTION public.t143_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"service_role"}' ELSE
    json_build_object('sub', p_user, 'role', 'authenticated',
      'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text END, true);
END;
$f$;
CREATE FUNCTION public.t143_err(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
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
-- How many rows a statement touched, as the current role (an UPDATE or DELETE row security refuses touches none).
CREATE FUNCTION public.t143_rows(p_sql text) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  EXECUTE p_sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$f$;
-- The clients a person reads, by name.
CREATE FUNCTION public.t143_sees(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  r text;
BEGIN
  PERFORM public.t143_as(p_user, p_role, p_ws);
  SELECT COALESCE(string_agg(name, ',' ORDER BY name), '') INTO r FROM public.clients;
  RETURN r;
END;
$f$;
CREATE FUNCTION public.t143_gate(p_user uuid, p_role text, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  r boolean;
BEGIN
  PERFORM public.t143_as(p_user, p_role);
  EXECUTE p_sql INTO r;
  RETURN COALESCE(r::text, 'null');
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t143_as(uuid, text, uuid), public.t143_err(text), public.t143_rows(text),
                          public.t143_sees(uuid, text, uuid), public.t143_gate(uuid, text, text) TO authenticated;

-- ── A. Structure ────────────────────────────────────────────────────────────
SELECT ok((SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
            WHERE oid IN ('public.clients'::regclass, 'public.client_links'::regclass)), 'A1 row security is forced on both tables');
SELECT is((SELECT string_agg(tablename || '.' || policyname || ':' || cmd, ',' ORDER BY tablename, policyname) FROM pg_policies
            WHERE schemaname = 'public' AND tablename IN ('clients', 'client_links')),
  'client_links.client_links_delete:DELETE,client_links.client_links_insert:INSERT,client_links.client_links_select:SELECT,client_links.client_links_update:UPDATE,clients.clients_insert:INSERT,clients.clients_select:SELECT,clients.clients_update:UPDATE',
  'A2 exactly these policies: no DELETE on clients');
SELECT ok(NOT has_table_privilege('anon', 'public.clients', 'SELECT') AND NOT has_table_privilege('anon', 'public.client_links', 'SELECT')
          AND NOT has_table_privilege('authenticated', 'public.clients', 'DELETE')
          AND NOT has_column_privilege('authenticated', 'public.clients', 'created_by', 'INSERT')
          AND NOT has_column_privilege('authenticated', 'public.clients', 'deleted_at', 'UPDATE')
          AND has_column_privilege('authenticated', 'public.clients', 'poc_email', 'UPDATE'),
  'A3 anon nothing; a client role writes the record''s fields, never the stamps, the company or the trash marks');
SELECT ok((SELECT bool_and(p.prosecdef) FROM pg_proc p WHERE p.oid IN ('public.can_access_client(uuid)'::regprocedure,
            'public.client_managed_by_me(uuid)'::regprocedure, 'public.fn_projects_sales_fields_guard()'::regprocedure,
            'public.clients_from_project_names()'::regprocedure))
          AND NOT has_function_privilege('authenticated', 'public.purge_trashed_clients(interval)', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.fn_projects_sales_fields_guard()', 'EXECUTE'),
  'A4 the helpers and the guard are definers; no client role runs the guard or the purge');
SELECT is((SELECT count(*)::int FROM pg_trigger WHERE tgrelid = 'public.projects'::regclass AND tgname = 'trg_projects_sales_fields_guard' AND tgtype = 23), 1,
  'A5 the guard runs BEFORE INSERT OR UPDATE on every project row');

-- ── B. Who reads a client ───────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT is(public.t143_sees('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin'), 'Acme,Zenith Co', 'B1 the admin reads every client of the company');
SELECT is(public.t143_sees('14300000-0000-0000-0000-000000000001', 'manager'), 'Acme', 'B2 a company manager who manages Acme''s project reads Acme only');
SELECT is(public.t143_sees('14300000-0000-0000-0000-000000000002', 'manager'), 'Zenith Co', 'B3 a company manager reads the client they made, and no other');
SELECT is(public.t143_sees('14300000-0000-0000-0000-000000000003', 'user'), 'Acme', 'B4 a project''s manager who is a basic user reads their project''s client');
SELECT is(public.t143_sees('14300000-0000-0000-0000-000000000004', 'user'), '', 'B5 a reviewer reads no client');
SELECT is(public.t143_sees('14300000-0000-0000-0000-000000000005', 'user'), '', 'B6 a member seat reads no client');
SELECT is(public.t143_sees('14300000-0000-0000-0000-000000000006', 'user'), '', 'B7 a basic user reads no client');
SELECT is(public.t143_sees('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', '22222222-2222-2222-2222-222222222222'), 'Beta', 'B8 another company''s admin reads only their own');

-- ── C. Who writes a client ──────────────────────────────────────────────────
SELECT public.t143_as('14300000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t143_err($$INSERT INTO public.clients (name) VALUES ('Billboard Media') RETURNING id, name, created_by$$), 'no refusal',
  'C1 a company manager makes a client in the caller''s exact shape (the name only, the row returned)');
SELECT is(public.t143_sees('14300000-0000-0000-0000-000000000002', 'manager'), 'Billboard Media,Zenith Co', 'C2 and reads it back');
SELECT public.t143_as('14300000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t143_err($$INSERT INTO public.clients (name) VALUES ('Kim''s client')$$), '42501', 'C3 a basic user cannot make a client');
SELECT public.t143_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t143_err($$INSERT INTO public.clients (name) VALUES ('ACME')$$), '23505', 'C4 no two live clients of one company share a name, capitals ignored');
SELECT is(public.t143_err($$INSERT INTO public.clients (name) VALUES (' Acme Two')$$), '23514', 'C5 a name is sent trimmed');
SELECT public.t143_as('14300000-0000-0000-0000-000000000001', 'manager');
SELECT is(public.t143_rows($$UPDATE public.clients SET poc_name = 'Sam' WHERE id = 'c1430000-0000-0000-0000-000000000001'$$), 1,
  'C6 the manager of Acme''s project changes Acme');
SELECT public.t143_as('14300000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t143_rows($$UPDATE public.clients SET poc_name = 'Lee' WHERE id = 'c1430000-0000-0000-0000-000000000001'$$), 0,
  'C7 a company manager who does not manage it changes nothing');
SELECT is(public.t143_err($$DELETE FROM public.clients WHERE id = 'c1430000-0000-0000-0000-000000000002'$$), '42501',
  'C8 nobody deletes a client directly');
SELECT is(public.t143_err($$UPDATE public.clients SET deleted_at = now() WHERE id = 'c1430000-0000-0000-0000-000000000002'$$), '42501',
  'C9 nor puts it in the Trash by hand');
SELECT is(public.t143_err($$INSERT INTO public.clients (name, created_by) VALUES ('Forged', '14300000-0000-0000-0000-000000000006')$$), '42501',
  'C10 nor says who made it');

-- ── D. A client's links ─────────────────────────────────────────────────────
SELECT public.t143_as('14300000-0000-0000-0000-000000000001', 'manager');
SELECT is(public.t143_rows($$INSERT INTO public.client_links (id, client_id, label, url) VALUES ('d1430000-0000-0000-0000-000000000001', 'c1430000-0000-0000-0000-000000000001', 'Site', 'https://acme.test')$$), 1,
  'D1 Acme''s audience adds a link');
SELECT public.t143_as('14300000-0000-0000-0000-000000000004', 'user');
SELECT is(public.t143_err($$INSERT INTO public.client_links (client_id, url) VALUES ('c1430000-0000-0000-0000-000000000001', 'https://acme.test/x')$$), '42501',
  'D2 a reviewer cannot');
SELECT public.t143_as('14300000-0000-0000-0000-000000000003', 'user');
SELECT is((SELECT count(*)::int FROM public.client_links), 1, 'D3 Billboard''s manager reads Acme''s link');
SELECT public.t143_as('14300000-0000-0000-0000-000000000002', 'manager');
SELECT is((SELECT count(*)::int FROM public.client_links), 0, 'D4 a company manager who does not manage it reads none');
SELECT public.t143_as('14300000-0000-0000-0000-000000000001', 'manager');
SELECT is(public.t143_err($$INSERT INTO public.client_links (client_id, url) VALUES ('c1430000-0000-0000-0000-000000000001', 'ftp://acme.test')$$), '23514',
  'D5 a link is http or https');
SELECT is(public.t143_rows($$DELETE FROM public.client_links WHERE id = 'd1430000-0000-0000-0000-000000000001'$$), 1,
  'D6 and its audience removes it');

-- ── E. A project's client and stage ─────────────────────────────────────────
SELECT public.t143_as('14300000-0000-0000-0000-000000000005', 'user');
SELECT is(public.t143_rows($$UPDATE public.projects SET description = 'by MB' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), 1,
  'E1 a member seat still changes the project''s other fields: the guard ignores them');
SELECT is(public.t143_err($$UPDATE public.projects SET sales_stage = 'bidding' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), '42501',
  'E2 but not its stage');
SELECT public.t143_as('14300000-0000-0000-0000-000000000004', 'user');
SELECT is(public.t143_rows($$UPDATE public.projects SET sales_stage = 'bidding' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), 0,
  'E3 a reviewer changes nothing (row security refuses the row)');
SELECT public.t143_as('14300000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t143_err($$UPDATE public.projects SET sales_stage = 'bidding' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), '42501',
  'E4 a company manager who does not manage it cannot change its stage');
SELECT public.t143_as('14300000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t143_rows($$UPDATE public.projects SET sales_stage = 'bidding' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), 1,
  'E5 its manager, a basic user company-wide, changes its stage');
RESET ROLE;
SELECT is((SELECT sales_stage || ':' || status::text FROM public.projects WHERE id = 'b1430000-0000-0000-0000-000000000001'),
  'bidding:' || (SELECT status::text FROM public.projects WHERE id = 'aaaa1111-0000-0000-0000-000000000001'),
  'E6 and the production status is untouched (the default, as on any new project)');
SET LOCAL ROLE authenticated;
SELECT public.t143_as('14300000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t143_err($$UPDATE public.projects SET sales_stage = 'won' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), '23514',
  'E7 a stage is one of the five');
SELECT is(public.t143_err($$UPDATE public.projects SET client_id = 'c1430000-0000-0000-0000-000000000002' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), '42501',
  'E8 its manager cannot link a client they cannot see');
SELECT public.t143_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t143_err($$UPDATE public.projects SET client_id = 'c1430000-0000-0000-0000-000000000003' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), '42501',
  'E9 nobody links another company''s client');
SELECT is(public.t143_rows($$UPDATE public.projects SET client_id = 'c1430000-0000-0000-0000-000000000002' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), 1,
  'E10 an admin links a client the project''s manager cannot see yet');
SELECT is((SELECT client_name FROM public.projects WHERE id = 'b1430000-0000-0000-0000-000000000001'), 'Zenith Co',
  'E11 and the project''s client name is the client''s name');
SELECT is(public.t143_sees('14300000-0000-0000-0000-000000000003', 'user'), 'Zenith Co',
  'E12 which the project''s manager now reads (and no longer Acme)');
SELECT public.t143_as('14300000-0000-0000-0000-000000000005', 'user');
SELECT is(public.t143_rows($$UPDATE public.projects SET client_name = 'Something else' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), 1,
  'E13 a member edits the client name of a linked project...');
SELECT is((SELECT client_name FROM public.projects WHERE id = 'b1430000-0000-0000-0000-000000000001'), 'Zenith Co',
  'E14 ...and it stays the client''s name');
SELECT public.t143_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t143_rows($$UPDATE public.projects SET client_id = 'c1430000-0000-0000-0000-000000000002' WHERE id = 'b1430000-0000-0000-0000-000000000002'$$), 1,
  'E15 the admin links the private project to Zenith Co too');
SELECT is(public.t143_rows($$UPDATE public.clients SET name = 'Zenith Company' WHERE id = 'c1430000-0000-0000-0000-000000000002'$$), 1,
  'E16 the admin renames the client');
RESET ROLE;
SELECT is((SELECT string_agg(client_name, ',' ORDER BY id) FROM public.projects
            WHERE id IN ('b1430000-0000-0000-0000-000000000001', 'b1430000-0000-0000-0000-000000000002')),
  'Zenith Company,Zenith Company', 'E17 the new name reaches every linked project, the private one included');
SET LOCAL ROLE authenticated;
SELECT public.t143_as('14300000-0000-0000-0000-000000000006', 'user');
SELECT is(public.t143_err($$UPDATE public.projects SET sales_stage = 'discovery' WHERE id = 'b1430000-0000-0000-0000-000000000003'$$), '23514',
  'E18 a personal space has no stage');
SELECT public.t143_as('14300000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t143_rows($$INSERT INTO public.projects (id, title, sales_stage) VALUES ('b1430000-0000-0000-0000-000000000021', 'New lead', 'discovery')$$), 1,
  'E19 whoever creates a project may give it a stage');
SELECT public.t143_as('14300000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t143_rows($$UPDATE public.projects SET client_id = NULL WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), 1,
  'E20 its manager unlinks the client');
RESET ROLE;
SELECT is((SELECT COALESCE(client_id::text, 'none') || ':' || client_name FROM public.projects WHERE id = 'b1430000-0000-0000-0000-000000000001'),
  'none:Zenith Company', 'E21 and the name stays, as text');

-- ── F. The Trash and the purge ──────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT public.t143_as('14300000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t143_err($$SELECT public.client_trash('c1430000-0000-0000-0000-000000000001')$$), '42501', 'F1 a company manager cannot trash a client');
SELECT public.t143_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t143_rows($$UPDATE public.projects SET client_id = 'c1430000-0000-0000-0000-000000000001' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), 1,
  'F2 (Billboard linked to Acme again)');
SELECT lives_ok($$SELECT public.client_trash('c1430000-0000-0000-0000-000000000001')$$, 'F3 an admin trashes Acme');
SELECT is(public.t143_sees('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin'), 'Billboard Media,Zenith Company', 'F4 a trashed client is not read');
SELECT is((SELECT string_agg(name, ',') FROM public.client_trash_list()), 'Acme', 'F5 the admin finds it in the Trash');
RESET ROLE;
SELECT is((SELECT client_id::text || ':' || client_name FROM public.projects WHERE id = 'b1430000-0000-0000-0000-000000000001'),
  'c1430000-0000-0000-0000-000000000001:Acme', 'F6 its project keeps the link and the name');
SET LOCAL ROLE authenticated;
SELECT public.t143_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t143_rows($$INSERT INTO public.clients (id, name) VALUES ('c1430000-0000-0000-0000-000000000004', 'Acme')$$), 1, 'F7 the name is free again while Acme is in the Trash');
SELECT is(public.t143_err($$SELECT public.client_restore('c1430000-0000-0000-0000-000000000001')$$), '23505', 'F8 so Acme comes back only once the name is free');
SELECT public.t143_as('14300000-0000-0000-0000-000000000001', 'manager');
SELECT is((SELECT count(*)::int FROM public.client_trash_list()), 0, 'F9 the Trash is the admins''');
RESET ROLE;
SELECT public.t143_as(NULL, NULL);
UPDATE public.clients SET deleted_at = now() - interval '31 days' WHERE id = 'c1430000-0000-0000-0000-000000000001';
SET LOCAL ROLE service_role;
SELECT is(public.purge_trashed_clients(), 1::bigint, 'F10 the nightly purge removes a client trashed 31 days ago');
RESET ROLE;
SELECT is((SELECT COALESCE(client_id::text, 'none') || ':' || client_name FROM public.projects WHERE id = 'b1430000-0000-0000-0000-000000000001'),
  'none:Acme', 'F11 and its project keeps the name as text');

-- ── G. The one-time button ──────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT public.t143_as('14300000-0000-0000-0000-000000000001', 'manager');
SELECT is(public.t143_err($$SELECT public.clients_from_project_names()$$), '42501', 'G1 only an admin presses it');
RESET ROLE;
CREATE TEMP TABLE t143_names AS SELECT id, client_name FROM public.projects;
GRANT SELECT ON t143_names TO authenticated;
SET LOCAL ROLE authenticated;
SELECT public.t143_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT set_config('t143.out', public.clients_from_project_names()::text, true);
SELECT is((current_setting('t143.out')::jsonb ->> 'created') || ',' || (current_setting('t143.out')::jsonb ->> 'linked'), '1,3',
  'G2 one new client (Zenith, as most of its projects spell it); three projects linked (the two Zeniths, and Billboard to the live Acme)');
SELECT ok(jsonb_array_length(current_setting('t143.out')::jsonb -> 'to_link_by_hand') = 2
          AND current_setting('t143.out')::jsonb -> 'to_link_by_hand' @> '[{"name": "ZENITH", "projects": 1}, {"name": "zenith ", "projects": 1}]'::jsonb,
  'G3 the other spellings are listed, to be linked by hand');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.projects p JOIN t143_names n ON n.id = p.id WHERE p.client_name IS DISTINCT FROM n.client_name), 0,
  'G4 no project''s client name changed by even a letter');
SELECT is((SELECT count(*)::int FROM public.clients WHERE name = 'Hidden Co'), 0, 'G5 a private project''s name makes no client');
SET LOCAL ROLE authenticated;
SELECT public.t143_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.clients_from_project_names() ->> 'created', '0', 'G6 pressed again, it makes nothing twice');

-- ── I. A client's notes, the helper ─────────────────────────────────────────
SELECT is(public.t143_gate('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', $$SELECT public.can_access_client_notes('c1430000-0000-0000-0000-000000000004', 'shared') AND public.can_access_client_notes('c1430000-0000-0000-0000-000000000004', 'memory')$$),
  'true', 'I1 the admin reads both of a client''s pages');
SELECT is(public.t143_gate('14300000-0000-0000-0000-000000000003', 'user', $$SELECT public.can_access_client_notes('c1430000-0000-0000-0000-000000000004', 'shared')::text || public.can_access_client_notes('c1430000-0000-0000-0000-000000000004', 'memory')::text = 'truefalse'$$),
  'true', 'I2 the manager of its project reads its Notes, not its AI memory');
SELECT is(public.t143_gate('14300000-0000-0000-0000-000000000002', 'manager', $$SELECT public.can_access_client_notes((SELECT id FROM public.clients WHERE name = 'Billboard Media'), 'shared')$$),
  'false', 'I3 its creator, who manages none of its projects, does not read its Notes');

-- ── J. History ──────────────────────────────────────────────────────────────
RESET ROLE;
SELECT is((SELECT string_agg(DISTINCT action, ',' ORDER BY action) FROM public.edit_history
            WHERE entity_type = 'clients' AND entity_id = 'c1430000-0000-0000-0000-000000000002'),
  'create,update', 'J1 a client''s changes are in history');

-- ── K. Failing controls ─────────────────────────────────────────────────────
CREATE FUNCTION public.t143_plant(p_fn regprocedure, p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  d text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(d) - length(replace(d, p_from, ''))) / length(p_from) <> 1 THEN
    RAISE EXCEPTION 'plant: % is not found exactly once in %', p_from, p_fn;
  END IF;
  EXECUTE replace(d, p_from, p_to);
END;
$f$;
SELECT public.t143_plant('public.client_managed_by_me(uuid)', 'AND pm.project_role = ''manager''', '');
SET LOCAL ROLE authenticated;
SELECT is(public.t143_sees('14300000-0000-0000-0000-000000000004', 'user'), 'Acme',
  'K1 control: without the manager-seat test a reviewer reads Billboard''s client (B5 would fail)');
RESET ROLE;
SELECT public.t143_plant('public.fn_projects_sales_fields_guard()', 'AND NOT public.can_access_project_deal(OLD.id)', 'AND false');
SET LOCAL ROLE authenticated;
SELECT public.t143_as('14300000-0000-0000-0000-000000000005', 'user');
SELECT is(public.t143_rows($$UPDATE public.projects SET sales_stage = 'active' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), 1,
  'K2 control: without the money test a member seat changes the stage (E2 would fail)');
RESET ROLE;
SELECT public.t143_plant('public.fn_projects_sales_fields_guard()', 'OR (v_bound AND NOT public.can_access_client(NEW.client_id))', '');
SET LOCAL ROLE authenticated;
SELECT public.t143_as('14300000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t143_rows($$UPDATE public.projects SET client_id = 'c1430000-0000-0000-0000-000000000002' WHERE id = 'b1430000-0000-0000-0000-000000000001'$$), 1,
  'K3 control: without the client test a manager links a client they cannot see (E8 would fail)');
RESET ROLE;
ALTER POLICY clients_insert ON public.clients WITH CHECK (
  deleted_at IS NULL AND workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id())));
SET LOCAL ROLE authenticated;
SELECT public.t143_as('14300000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t143_err($$INSERT INTO public.clients (name) VALUES ('Kim''s client')$$), 'no refusal',
  'K4 control: without the role test a basic user makes a client (C3 would fail)');
RESET ROLE;
DROP INDEX public.clients_live_name_key;
SET LOCAL ROLE authenticated;
SELECT public.t143_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t143_err($$INSERT INTO public.clients (name) VALUES ('ZENITH COMPANY')$$), 'no refusal',
  'K5 control: without the live-name index two clients share a name (C4 would fail)');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
