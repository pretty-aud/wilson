-- =============================================================================
-- 147_project_personal_notes.sql — the assistant, clients and Pipeline, step F (0145): a person's private notes page
-- on a project, its versions, and the admins' one logged door. project_personal_note_versions is COVERED_BY this suite.
--
-- A. Structure.  B. The owner alone.  C. The door: it logs first, and refuses everyone else.  D. The server.
-- E. Versions.  F. The project in the Trash.  G. Never in history.  H. Where a save came from.
-- I. Failing controls, planted in this rolled-back run.
--
-- The cast, company A: the admin (user_a); M1 a company manager who manages Billboard; P and Q basic users with
-- member seats on Billboard; DAD a token that still says admin over a row that says user. Company B: its admin.
-- =============================================================================

BEGIN;
SELECT plan(38);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('14700000-0000-0000-0000-000000000001'::uuid, 'm1_147@test.local'),
    ('14700000-0000-0000-0000-000000000003'::uuid, 'p_147@test.local'),
    ('14700000-0000-0000-0000-000000000004'::uuid, 'q_147@test.local'),
    ('14700000-0000-0000-0000-00000000000b'::uuid, 'dad_147@test.local')) u(id, email)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', '14700000-0000-0000-0000-000000000001', 'manager', 't147_m1', 'Sam', true),
  ('11111111-1111-1111-1111-111111111111', '14700000-0000-0000-0000-000000000003', 'user', 't147_p', 'Kim', true),
  ('11111111-1111-1111-1111-111111111111', '14700000-0000-0000-0000-000000000004', 'user', 't147_q', 'Dana', true),
  ('11111111-1111-1111-1111-111111111111', '14700000-0000-0000-0000-00000000000b', 'user', 't147_dad', 'Lee', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;
INSERT INTO public.projects (id, workspace_id, title, created_by) VALUES
  ('b1470000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Billboard', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
INSERT INTO public.project_members (project_id, user_id, workspace_id, project_role) VALUES
  ('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'member');

CREATE FUNCTION public.t147_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text, true);
END;
$f$;
CREATE FUNCTION public.t147_err(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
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
CREATE FUNCTION public.t147_count(p_user uuid, p_role text, p_sql text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  PERFORM public.t147_as(p_user, p_role, p_ws);
  EXECUTE p_sql INTO n;
  RETURN n;
END;
$f$;
CREATE FUNCTION public.t147_call(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  r record;
BEGIN
  EXECUTE p_sql INTO r;
  RETURN r.saved::text || '/' || r.revision::text || '/' || r.body;
END;
$f$;
CREATE FUNCTION public.t147_marks(p_surface text, p_headers text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('wilson.surface', COALESCE(p_surface, ''), true);
  PERFORM set_config('request.headers', COALESCE(p_headers, ''), true);
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t147_as(uuid, text, uuid), public.t147_err(text), public.t147_count(uuid, text, text, uuid),
                          public.t147_call(text), public.t147_marks(text, text) TO authenticated;

-- ── A. Structure ────────────────────────────────────────────────────────────
SELECT ok((SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
            WHERE oid IN ('public.project_personal_notes'::regclass, 'public.project_personal_note_versions'::regclass)),
  'A1 row security is forced on the page and its versions');
SELECT ok(NOT has_table_privilege('service_role', 'public.project_personal_notes', 'SELECT')
          AND NOT has_table_privilege('service_role', 'public.project_personal_notes', 'UPDATE')
          AND NOT has_table_privilege('service_role', 'public.project_personal_note_versions', 'SELECT'),
  'A2 the server''s role holds no right on either table');
SELECT is((SELECT string_agg(policyname, ',' ORDER BY policyname) FROM pg_policies WHERE schemaname = 'public'
            AND tablename IN ('project_personal_notes', 'project_personal_note_versions')),
  'project_personal_note_versions_select,project_personal_notes_insert,project_personal_notes_select,project_personal_notes_update',
  'A3 the owner''s policies only: no delete, no admin arm');

-- ── B. The owner alone ──────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT public.t147_as('14700000-0000-0000-0000-000000000003', 'user');
SELECT public.t147_marks(NULL, NULL);
SELECT is(public.t147_call($$SELECT * FROM public.personal_note_save('b1470000-0000-0000-0000-000000000001', 0, 'Ask about the dock lights.')$$),
  'true/1/Ask about the dock lights.', 'B1 a person makes their page by its first save');
SELECT is(public.t147_count('14700000-0000-0000-0000-000000000003', 'user', $$SELECT count(*)::int FROM public.project_personal_notes$$), 1,
  'B2 and reads it');
SELECT is(public.t147_count('14700000-0000-0000-0000-000000000004', 'user', $$SELECT count(*)::int FROM public.project_personal_notes$$), 0,
  'B3 another member does not');
SELECT is(public.t147_count('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', $$SELECT count(*)::int FROM public.project_personal_notes$$), 0,
  'B4 nor does an admin, reading the table');
SELECT is(public.t147_count('14700000-0000-0000-0000-000000000001', 'manager', $$SELECT count(*)::int FROM public.project_personal_notes$$), 0,
  'B5 nor the project''s manager');
SELECT public.t147_as('14700000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t147_call($$SELECT * FROM public.personal_note_append('b1470000-0000-0000-0000-000000000001', 'And the crane.')$$),
  'true/2/Ask about the dock lights.' || E'\n\n' || 'And the crane.', 'B6 an append lands after a blank line');
SELECT is(public.t147_call($$SELECT * FROM public.personal_note_save('b1470000-0000-0000-0000-000000000001', 1, 'Stale.')$$),
  'false/2/Ask about the dock lights.' || E'\n\n' || 'And the crane.', 'B7 a save from an old revision changes nothing');
SELECT is(public.t147_err($$UPDATE public.project_personal_notes SET body = 'direct' WHERE project_id = 'b1470000-0000-0000-0000-000000000001'$$), '42501',
  'B8 a direct change of one''s own page is refused');
SELECT is(public.t147_err($$INSERT INTO public.project_personal_notes (project_id, user_id, body) VALUES ('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000004', 'for Q')$$), '42501',
  'B9 nobody writes a page in another person''s name');

-- ── C. The door ─────────────────────────────────────────────────────────────
SELECT public.t147_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is((SELECT convert_from(body, 'UTF8') FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')),
  'Ask about the dock lights.' || E'\n\n' || 'And the crane.', 'C1 an admin reads the page through the door');
RESET ROLE;
SELECT is((SELECT count(*)::int || ':' || min(actor_user_id::text) || ':' || min(context ->> 'owner_user_id') || ':' || min(context ->> 'project_id')
             FROM public.app_events WHERE code = 'WIL-4120' AND workspace_id = '11111111-1111-1111-1111-111111111111'),
  '1:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:14700000-0000-0000-0000-000000000003:b1470000-0000-0000-0000-000000000001',
  'C2 and one line is in the company log: who, whose page, which project');
SELECT is((SELECT count(*)::int FROM public.app_events WHERE code = 'WIL-4120' AND (message || context::text) LIKE '%dock%'), 0,
  'C3 never a word of the page');
SET LOCAL ROLE authenticated;
SELECT public.t147_as('14700000-0000-0000-0000-000000000001', 'manager');
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')$$), '42501',
  'C4 the door refuses a company manager');
SELECT public.t147_as('14700000-0000-0000-0000-00000000000b', 'admin');
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')$$), '42501',
  'C5 and a token that still says admin over a row that does not');
SELECT public.t147_as('14700000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')$$), '42501',
  'C6 and the owner (their own page is read the ordinary way)');
SELECT public.t147_as('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', '22222222-2222-2222-2222-222222222222');
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')$$), '42501',
  'C7 and another company''s admin');
SELECT public.t147_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT public.t147_marks('assistant', NULL);
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')$$), '42501',
  'C8 and an admin''s assistant (the mark set)');
SELECT public.t147_marks(NULL, '{"x-wilson-surface":"assistant_slack"}');
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')$$), '42501',
  'C9 and an admin''s assistant in Slack (the mark in the request headers)');
SELECT public.t147_marks(NULL, NULL);
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('aaaa1111-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')$$), 'no refusal',
  'C10 a project with no page for that person reads as nothing, still logged');
SELECT is((SELECT count(*)::int FROM public.personal_note_list_for_admin('b1470000-0000-0000-0000-000000000001')), 1,
  'C11 an admin sees who keeps a page on the project');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.app_events WHERE code = 'WIL-4120' AND workspace_id = '11111111-1111-1111-1111-111111111111'), 2,
  'C12 two opens, two lines; every refusal wrote none');

-- ── D. The server ───────────────────────────────────────────────────────────
SET LOCAL ROLE service_role;
SELECT is(public.t147_err($$SELECT count(*) FROM public.project_personal_notes$$), '42501', 'D1 the server''s role cannot read a page');
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')$$), '42501',
  'D2 nor open the door');
RESET ROLE;

-- ── E. Versions ─────────────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT public.t147_as('14700000-0000-0000-0000-000000000003', 'user');
SELECT count(*) FROM generate_series(1, 21) g, LATERAL public.personal_note_append('b1470000-0000-0000-0000-000000000001', 'line ' || g);
SELECT is(public.t147_count('14700000-0000-0000-0000-000000000003', 'user', $$SELECT count(*)::int FROM public.project_personal_note_versions$$), 20,
  'E1 after twenty-three saves the owner keeps the newest twenty versions');
SELECT is(public.t147_count('14700000-0000-0000-0000-000000000003', 'user', $$SELECT min(revision)::int FROM public.project_personal_note_versions$$), 4,
  'E2 the oldest three are gone');
SELECT is(public.t147_count('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', $$SELECT count(*)::int FROM public.project_personal_note_versions$$), 0,
  'E3 the versions are the owner''s alone');
RESET ROLE;

-- ── F. The project in the Trash ─────────────────────────────────────────────
UPDATE public.projects SET deleted_at = now() WHERE id = 'b1470000-0000-0000-0000-000000000001';
SET LOCAL ROLE authenticated;
SELECT is(public.t147_count('14700000-0000-0000-0000-000000000003', 'user', $$SELECT count(*)::int FROM public.project_personal_notes$$), 0,
  'F1 while its project is in the Trash the page is hidden from its owner too');
SELECT public.t147_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')$$), '42501',
  'F2 and the door is shut');
RESET ROLE;
UPDATE public.projects SET deleted_at = NULL WHERE id = 'b1470000-0000-0000-0000-000000000001';

-- ── G. Never in history ─────────────────────────────────────────────────────
SELECT is((SELECT count(*)::int FROM public.edit_history WHERE entity_type LIKE '%personal%' OR diff::text LIKE '%dock lights%'), 0,
  'G1 no history row holds a personal page');

-- ── H. Where a save came from ───────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT public.t147_as('14700000-0000-0000-0000-000000000004', 'user');
SELECT public.t147_marks('assistant', NULL);
SELECT public.personal_note_save('b1470000-0000-0000-0000-000000000001', 0, 'Q''s own page, by the assistant.');
SELECT public.t147_marks(NULL, NULL);
SELECT is(public.t147_count('14700000-0000-0000-0000-000000000004', 'user', $$SELECT count(*)::int FROM public.project_personal_notes WHERE updated_via = 'assistant'$$), 1,
  'H1 a save through the assistant says so');
RESET ROLE;

-- ── I. Failing controls ─────────────────────────────────────────────────────
CREATE FUNCTION public.t147_plant(p_fn regprocedure, p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  d text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(d) - length(replace(d, p_from, ''))) / length(p_from) <> 1 THEN
    RAISE EXCEPTION 'plant: % is not found exactly once in %', p_from, p_fn;
  END IF;
  EXECUTE replace(d, p_from, p_to);
END;
$f$;
SELECT public.t147_plant('public.personal_note_read_as_admin(uuid,uuid)', 'OR public.fn_assistant_mark_set() IS NOT NULL', '');
SET LOCAL ROLE authenticated;
SELECT public.t147_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT public.t147_marks('assistant', NULL);
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')$$), 'no refusal',
  'I1 control: without the mark test an admin''s assistant opens the page (C8 would fail)');
SELECT public.t147_marks(NULL, NULL);
RESET ROLE;
SELECT public.t147_plant('public.personal_note_read_as_admin(uuid,uuid)', 'OR NOT public.is_live_workspace_admin(v_ws)', 'OR public.current_app_role() IS DISTINCT FROM ''admin''');
SET LOCAL ROLE authenticated;
SELECT public.t147_as('14700000-0000-0000-0000-00000000000b', 'admin');
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000003')$$), 'no refusal',
  'I2 control: reading the token instead of the row lets a demoted admin in (C5 would fail)');
RESET ROLE;
ALTER POLICY project_personal_notes_select ON public.project_personal_notes USING (
  (user_id = auth.uid() OR public.current_app_role() = 'admin')
  AND workspace_id = public.current_workspace_id() AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_personal_notes.project_id));
SET LOCAL ROLE authenticated;
SELECT is(public.t147_count('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', $$SELECT count(*)::int FROM public.project_personal_notes$$), 2,
  'I3 control: an admin arm in the policy lets an admin read without the log (B4 would fail)');
RESET ROLE;
SELECT public.t147_plant('public.fn_personal_note_write_guard()', 'IF COALESCE(current_setting(''wilson.personal_note_write'', true), '''') <> ''on'' THEN', 'IF false THEN');
SET LOCAL ROLE authenticated;
SELECT public.t147_as('14700000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t147_err($$UPDATE public.project_personal_notes SET body = 'direct' WHERE project_id = 'b1470000-0000-0000-0000-000000000001'$$), 'no refusal',
  'I4 control: without the guard a page is written directly (B8 would fail)');
RESET ROLE;
-- The log refusing its line, without touching app_events itself (no lock on the company log): the door's own line made
-- one the log's CHECK refuses.
SELECT public.t147_plant('public.personal_note_read_as_admin(uuid,uuid)', '''WIL-4120'',', '''BAD-4120'',');
SET LOCAL ROLE authenticated;
SELECT public.t147_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t147_err($$SELECT * FROM public.personal_note_read_as_admin('b1470000-0000-0000-0000-000000000001', '14700000-0000-0000-0000-000000000004')$$), '23514',
  'I5 with the log refusing its line, the door hands over nothing: it stops');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
