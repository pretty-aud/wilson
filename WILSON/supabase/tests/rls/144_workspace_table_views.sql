-- =============================================================================
-- 144_workspace_table_views.sql — the assistant, clients and Pipeline, step C (0142): saved views of the Pipeline and
-- Clients tables.
--
-- A. Structure.  B. Who reads (the Pipeline audience).  C. Who writes (live admins and company managers).
-- D. The revision and the order.  E. The cap.  F. Failing controls, planted in this rolled-back run.
-- =============================================================================

BEGIN;
SELECT plan(21);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('14400000-0000-0000-0000-000000000001'::uuid, 'm1_144@test.local'),
    ('14400000-0000-0000-0000-000000000003'::uuid, 'pm_144@test.local'),
    ('14400000-0000-0000-0000-000000000004'::uuid, 'rv_144@test.local')) u(id, email)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', '14400000-0000-0000-0000-000000000001', 'manager', 't144_m1', 'Sam', true),
  ('11111111-1111-1111-1111-111111111111', '14400000-0000-0000-0000-000000000003', 'user', 't144_pm', 'Kim', true),
  ('11111111-1111-1111-1111-111111111111', '14400000-0000-0000-0000-000000000004', 'user', 't144_rv', 'Dana', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;
INSERT INTO public.projects (id, workspace_id, title, created_by) VALUES
  ('b1440000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Billboard', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
INSERT INTO public.project_members (project_id, user_id, workspace_id, project_role) VALUES
  ('b1440000-0000-0000-0000-000000000001', '14400000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1440000-0000-0000-0000-000000000001', '14400000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'reviewer');

CREATE FUNCTION public.t144_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text, true);
END;
$f$;
CREATE FUNCTION public.t144_err(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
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
CREATE FUNCTION public.t144_rows(p_sql text) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  EXECUTE p_sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$f$;
CREATE FUNCTION public.t144_count(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  PERFORM public.t144_as(p_user, p_role, p_ws);
  SELECT count(*) INTO n FROM public.workspace_table_views;
  RETURN n;
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t144_as(uuid, text, uuid), public.t144_err(text), public.t144_rows(text),
                          public.t144_count(uuid, text, uuid) TO authenticated;

INSERT INTO public.workspace_table_views (id, workspace_id, table_key, name, config) VALUES
  ('e1440000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'pipeline', 'All deals', '{"sort":"stage"}'),
  ('e1440000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'pipeline', 'Bidding', '{"filter":"bidding"}'),
  ('e1440000-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', 'clients', 'Theirs', '{}');

-- ── A. Structure ────────────────────────────────────────────────────────────
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.workspace_table_views'::regclass),
  'A1 row security is forced');
SELECT ok(NOT has_table_privilege('anon', 'public.workspace_table_views', 'SELECT')
          AND NOT has_column_privilege('authenticated', 'public.workspace_table_views', 'revision', 'UPDATE')
          AND NOT has_column_privilege('authenticated', 'public.workspace_table_views', 'workspace_id', 'INSERT')
          AND has_column_privilege('authenticated', 'public.workspace_table_views', 'config', 'UPDATE'),
  'A2 a client writes the name, the place and the config, never the revision or the company');

-- ── B. Who reads ────────────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT is(public.t144_count('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin'), 2, 'B1 an admin reads the company''s views');
SELECT is(public.t144_count('14400000-0000-0000-0000-000000000001', 'manager'), 2, 'B2 a company manager does');
SELECT is(public.t144_count('14400000-0000-0000-0000-000000000003', 'user'), 2, 'B3 a project''s manager, who may open the Pipeline, does');
SELECT is(public.t144_count('14400000-0000-0000-0000-000000000004', 'user'), 0, 'B4 a reviewer reads none');
SELECT is(public.t144_count('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', '22222222-2222-2222-2222-222222222222'), 1,
  'B5 another company''s admin reads only their own');

-- ── C. Who writes ───────────────────────────────────────────────────────────
SELECT public.t144_as('14400000-0000-0000-0000-000000000001', 'manager');
SELECT is(public.t144_err($$INSERT INTO public.workspace_table_views (table_key, name, config) VALUES ('clients', 'By name', '{}') RETURNING id, revision$$), 'no refusal',
  'C1 a company manager saves a view, in the caller''s exact shape');
SELECT public.t144_as('14400000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t144_err($$INSERT INTO public.workspace_table_views (table_key, name) VALUES ('pipeline', 'Mine')$$), '42501',
  'C2 a project''s manager who is a basic user does not');
SELECT is(public.t144_rows($$UPDATE public.workspace_table_views SET name = 'Renamed' WHERE id = 'e1440000-0000-0000-0000-000000000001'$$), 0,
  'C3 nor changes one');
SELECT is(public.t144_rows($$DELETE FROM public.workspace_table_views WHERE id = 'e1440000-0000-0000-0000-000000000001'$$), 0,
  'C4 nor removes one');
SELECT public.t144_as('14400000-0000-0000-0000-000000000001', 'manager');
SELECT is(public.t144_err($$INSERT INTO public.workspace_table_views (table_key, name) VALUES ('tasks', 'Wrong table')$$), '23514',
  'C5 the company''s tables are pipeline and clients');

-- ── D. The revision and the order ───────────────────────────────────────────
RESET ROLE;
SELECT set_config('t144.rev', (SELECT revision::text FROM public.workspace_table_views WHERE id = 'e1440000-0000-0000-0000-000000000001'), true);
SET LOCAL ROLE authenticated;
SELECT public.t144_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t144_rows($$UPDATE public.workspace_table_views SET name = 'Every deal' WHERE id = 'e1440000-0000-0000-0000-000000000001'$$), 1,
  'D1 an admin renames a view');
SELECT is((SELECT revision::text FROM public.workspace_table_views WHERE id = 'e1440000-0000-0000-0000-000000000001'), current_setting('t144.rev'),
  'D2 a rename keeps the revision');
SELECT is(public.t144_rows($$UPDATE public.workspace_table_views SET config = '{"sort":"client"}' WHERE id = 'e1440000-0000-0000-0000-000000000001' AND revision = current_setting('t144.rev')::bigint$$), 1,
  'D3 a change of config made from the current revision is saved');
SELECT isnt((SELECT revision::text FROM public.workspace_table_views WHERE id = 'e1440000-0000-0000-0000-000000000001'), current_setting('t144.rev'),
  'D4 and moves the revision, so a save from the old one changes nothing');
SELECT is(public.t144_rows($$SELECT * FROM public.reorder_workspace_table_views('pipeline',
            ARRAY['e1440000-0000-0000-0000-000000000002'::uuid, 'e1440000-0000-0000-0000-000000000001'::uuid])$$), 1,
  'D5 a reorder moves only the views whose place changes');
SELECT is((SELECT string_agg(name, ',' ORDER BY position, name) FROM public.workspace_table_views WHERE table_key = 'pipeline'),
  'Bidding,Every deal', 'D6 and puts them in the order asked');

-- ── E. The cap ──────────────────────────────────────────────────────────────
RESET ROLE;
INSERT INTO public.workspace_table_views (workspace_id, table_key, name)
SELECT '11111111-1111-1111-1111-111111111111', 'pipeline', 'View ' || g FROM generate_series(1, 198) g;
SET LOCAL ROLE authenticated;
SELECT public.t144_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t144_err($$INSERT INTO public.workspace_table_views (table_key, name) VALUES ('pipeline', 'One too many')$$), '54000',
  'E1 at most 200 views per table per company');
RESET ROLE;

-- ── F. Failing controls ─────────────────────────────────────────────────────
ALTER POLICY workspace_table_views_select ON public.workspace_table_views USING (
  workspace_id = public.current_workspace_id() AND (SELECT public.has_active_membership(public.current_workspace_id())));
SET LOCAL ROLE authenticated;
SELECT isnt(public.t144_count('14400000-0000-0000-0000-000000000004', 'user'), 0,
  'F1 control: without can_open_pipeline a reviewer reads the views (B4 would fail)');
RESET ROLE;
ALTER POLICY workspace_table_views_insert ON public.workspace_table_views WITH CHECK (
  workspace_id = public.current_workspace_id() AND (SELECT public.has_active_membership(public.current_workspace_id())));
DROP TRIGGER trg_workspace_table_views_cap ON public.workspace_table_views;
SET LOCAL ROLE authenticated;
SELECT public.t144_as('14400000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t144_err($$INSERT INTO public.workspace_table_views (table_key, name) VALUES ('clients', 'Mine')$$), 'no refusal',
  'F2 control: without the admin-or-manager test a basic user saves a view (C2 would fail)');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
