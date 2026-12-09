-- =============================================================================
-- 146_project_notes.sql — the assistant, clients and Pipeline, step E (0144): the notes pages and their two writers.
-- client_notes and company_notes are COVERED_BY this suite.
--
-- A. Structure.  B. Who reads a project's pages.  C. A client's pages.  D. The company notes.
-- E. note_save and note_append: only from the current revision; appends never lost; no other way in; the limit.
-- F. History.  G. Failing controls, planted in this rolled-back run.
-- Two writers at the same instant on two connections cannot be shown in one pgTAP transaction: that walk is done by
-- hand on dev and written down in the build's record.
-- =============================================================================

BEGIN;
SELECT plan(37);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('14600000-0000-0000-0000-000000000001'::uuid, 'm1_146@test.local'),
    ('14600000-0000-0000-0000-000000000002'::uuid, 'm2_146@test.local'),
    ('14600000-0000-0000-0000-000000000003'::uuid, 'pm_146@test.local'),
    ('14600000-0000-0000-0000-000000000004'::uuid, 'rv_146@test.local'),
    ('14600000-0000-0000-0000-000000000005'::uuid, 'mb_146@test.local'),
    ('14600000-0000-0000-0000-000000000006'::uuid, 'bu_146@test.local')) u(id, email)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', '14600000-0000-0000-0000-000000000001', 'manager', 't146_m1', 'Sam', true),
  ('11111111-1111-1111-1111-111111111111', '14600000-0000-0000-0000-000000000002', 'manager', 't146_m2', 'Lee', true),
  ('11111111-1111-1111-1111-111111111111', '14600000-0000-0000-0000-000000000003', 'user', 't146_pm', 'Kim', true),
  ('11111111-1111-1111-1111-111111111111', '14600000-0000-0000-0000-000000000004', 'user', 't146_rv', 'Dana', true),
  ('11111111-1111-1111-1111-111111111111', '14600000-0000-0000-0000-000000000005', 'user', 't146_mb', 'MB', true),
  ('11111111-1111-1111-1111-111111111111', '14600000-0000-0000-0000-000000000006', 'user', 't146_bu', 'BU', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;
INSERT INTO public.clients (id, workspace_id, name, created_by) VALUES
  ('c1460000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Acme', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  ('c1460000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Zenith', '14600000-0000-0000-0000-000000000002');
INSERT INTO public.projects (id, workspace_id, title, created_by, client_id) VALUES
  ('b1460000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Billboard', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'c1460000-0000-0000-0000-000000000001');
INSERT INTO public.project_members (project_id, user_id, workspace_id, project_role) VALUES
  ('b1460000-0000-0000-0000-000000000001', '14600000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1460000-0000-0000-0000-000000000001', '14600000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1460000-0000-0000-0000-000000000001', '14600000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'reviewer'),
  ('b1460000-0000-0000-0000-000000000001', '14600000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'member');

CREATE FUNCTION public.t146_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"service_role"}' ELSE
    json_build_object('sub', p_user, 'role', 'authenticated',
      'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text END, true);
END;
$f$;
CREATE FUNCTION public.t146_err(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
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
CREATE FUNCTION public.t146_sees(p_user uuid, p_role text, p_sql text) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  PERFORM public.t146_as(p_user, p_role);
  EXECUTE p_sql INTO n;
  RETURN n;
END;
$f$;
-- One call of a writer, as text: saved/revision/body.
CREATE FUNCTION public.t146_call(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  r record;
BEGIN
  EXECUTE p_sql INTO r;
  RETURN r.saved::text || '/' || r.revision::text || '/' || r.body;
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t146_as(uuid, text, uuid), public.t146_err(text), public.t146_sees(uuid, text, text),
                          public.t146_call(text) TO authenticated;

-- Pages written by the admin through the writers.
SET LOCAL ROLE authenticated;
SELECT public.t146_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT public.note_save('project', 'b1460000-0000-0000-0000-000000000001', 'memory', 0, 'Bid sent 2026-12-01.');
SELECT public.note_save('client', 'c1460000-0000-0000-0000-000000000001', 'shared', 0, 'Prefers calls.');
SELECT public.note_save('client', 'c1460000-0000-0000-0000-000000000001', 'memory', 0, 'Paid on time twice.');
SELECT public.note_save('company', '11111111-1111-1111-1111-111111111111', 'shared', 0, 'We are Acme''s agency.');
RESET ROLE;

-- ── A. Structure ────────────────────────────────────────────────────────────
SELECT ok((SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
            WHERE oid IN ('public.project_notes'::regclass, 'public.client_notes'::regclass, 'public.company_notes'::regclass)),
  'A1 row security is forced on the three tables');
SELECT is((SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public'
            AND tablename IN ('project_notes', 'client_notes', 'company_notes')), 9,
  'A2 nine policies: select, insert and update on each; no delete');
SELECT ok(NOT has_table_privilege('authenticated', 'public.project_notes', 'DELETE')
          AND NOT has_column_privilege('authenticated', 'public.project_notes', 'revision', 'UPDATE')
          AND NOT has_column_privilege('authenticated', 'public.client_notes', 'revision', 'INSERT')
          AND NOT has_table_privilege('anon', 'public.company_notes', 'SELECT'),
  'A3 nobody deletes a page or writes a revision');
SELECT ok(NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.note_save(text,uuid,text,bigint,text)'::regprocedure)
          AND NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.note_append(text,uuid,text,text)'::regprocedure),
  'A4 both writers run as the caller');

-- ── B. Who reads a project's pages ──────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT is(public.t146_sees('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', $$SELECT count(*)::int FROM public.project_notes$$), 1, 'B1 the admin reads Billboard''s AI memory');
SELECT is(public.t146_sees('14600000-0000-0000-0000-000000000001', 'manager', $$SELECT count(*)::int FROM public.project_notes$$), 1, 'B2 a company manager who manages it does');
SELECT is(public.t146_sees('14600000-0000-0000-0000-000000000002', 'manager', $$SELECT count(*)::int FROM public.project_notes$$), 0, 'B3 a company manager who does not, does not');
SELECT is(public.t146_sees('14600000-0000-0000-0000-000000000003', 'user', $$SELECT count(*)::int FROM public.project_notes$$), 1, 'B4 its manager, a basic user company-wide, does');
SELECT is(public.t146_sees('14600000-0000-0000-0000-000000000004', 'user', $$SELECT count(*)::int FROM public.project_notes$$), 0, 'B5 a reviewer never does (Q7)');
SELECT is(public.t146_sees('14600000-0000-0000-0000-000000000005', 'user', $$SELECT count(*)::int FROM public.project_notes$$), 0, 'B6 a member seat does not');
SELECT is(public.t146_sees('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', $$SELECT count(*)::int FROM public.project_notes$$), 0, 'B7 another company does not');

-- ── C. A client's pages ─────────────────────────────────────────────────────
SELECT is(public.t146_sees('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', $$SELECT count(*)::int FROM public.client_notes$$), 2, 'C1 the admin reads Acme''s Notes and AI memory');
SELECT is(public.t146_sees('14600000-0000-0000-0000-000000000003', 'user',
            $$SELECT ((count(*) FILTER (WHERE kind = 'shared')) * 10 + count(*) FILTER (WHERE kind = 'memory'))::int FROM public.client_notes$$), 10,
  'C2 the manager of its project reads Acme''s Notes page, never its AI memory');
SELECT is(public.t146_sees('14600000-0000-0000-0000-000000000002', 'manager', $$SELECT count(*)::int FROM public.client_notes$$), 0,
  'C3 a company manager who manages none of its projects reads neither');

-- ── D. The company notes ────────────────────────────────────────────────────
SELECT is(public.t146_sees('14600000-0000-0000-0000-000000000002', 'manager', $$SELECT count(*)::int FROM public.company_notes$$), 1, 'D1 a company manager reads the company notes');
SELECT public.t146_as('14600000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t146_call($$SELECT * FROM public.note_append('company', '11111111-1111-1111-1111-111111111111', 'shared', 'Lee was here.')$$),
  'true/2/We are Acme''s agency.' || E'\n\n' || 'Lee was here.', 'D2 and changes them (Q9, "Managers too")');
SELECT is(public.t146_sees('14600000-0000-0000-0000-000000000003', 'user', $$SELECT count(*)::int FROM public.company_notes$$), 0, 'D3 a basic user reads none');
SELECT public.t146_as('14600000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t146_err($$SELECT * FROM public.note_save('company', '22222222-2222-2222-2222-222222222222', 'shared', 0, 'x')$$), '42501',
  'D4 nobody writes another company''s notes');

-- ── E. The writers ──────────────────────────────────────────────────────────
SELECT public.t146_as('14600000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t146_call($$SELECT * FROM public.note_save('project', 'b1460000-0000-0000-0000-000000000001', 'shared', 0, 'Kickoff on Monday.')$$),
  'true/1/Kickoff on Monday.', 'E1 the first save of a page makes it, at revision 1');
SELECT is(public.t146_call($$SELECT * FROM public.note_save('project', 'b1460000-0000-0000-0000-000000000001', 'shared', 0, 'Another first.')$$),
  'false/1/Kickoff on Monday.', 'E2 a second "first" save loses nothing: it is refused and gets the page back');
SELECT is(public.t146_call($$SELECT * FROM public.note_save('project', 'b1460000-0000-0000-0000-000000000001', 'shared', 1, 'Kickoff on Tuesday.')$$),
  'true/2/Kickoff on Tuesday.', 'E3 a save from the current revision is saved');
SELECT is(public.t146_call($$SELECT * FROM public.note_save('project', 'b1460000-0000-0000-0000-000000000001', 'shared', 1, 'Stale text.')$$),
  'false/2/Kickoff on Tuesday.', 'E4 a save from an old revision changes nothing and hands back the newer text');
SELECT public.t146_as('14600000-0000-0000-0000-000000000001', 'manager');
SELECT public.note_append('project', 'b1460000-0000-0000-0000-000000000001', 'shared', 'Sam: bring the deck.');
SELECT public.t146_as('14600000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t146_call($$SELECT * FROM public.note_append('project', 'b1460000-0000-0000-0000-000000000001', 'shared', 'Kim: booked the room.')$$),
  'true/4/Kickoff on Tuesday.' || E'\n\n' || 'Sam: bring the deck.' || E'\n\n' || 'Kim: booked the room.',
  'E5 two appends both land, each after a blank line');
SELECT is(public.t146_err($$UPDATE public.project_notes SET body = 'overwritten' WHERE project_id = 'b1460000-0000-0000-0000-000000000001'$$), '42501',
  'E6 a direct change of a page is refused, for its own audience');
SELECT is(public.t146_err($$INSERT INTO public.client_notes (client_id, kind, body) VALUES ('c1460000-0000-0000-0000-000000000001', 'shared', 'x')$$), '42501',
  'E7 and so is a direct insert');
SELECT is(public.t146_err($$SELECT * FROM public.note_save('project', 'b1460000-0000-0000-0000-000000000001', 'shared', 4, repeat('x', 100001))$$), '22001',
  'E8 a page holds 100,000 characters at most');
SELECT is(public.t146_err($$SELECT * FROM public.note_append('project', 'b1460000-0000-0000-0000-000000000001', 'shared', repeat('x', 99990))$$), '22001',
  'E9 an append that would pass the limit is refused...');
SELECT is((SELECT revision FROM public.project_notes WHERE project_id = 'b1460000-0000-0000-0000-000000000001' AND kind = 'shared'), 4::bigint,
  'E10 ...and adds nothing');
SELECT public.t146_as('14600000-0000-0000-0000-000000000004', 'user');
SELECT is(public.t146_err($$SELECT * FROM public.note_save('project', 'b1460000-0000-0000-0000-000000000001', 'shared', 4, 'Dana''s view')$$), '42501',
  'E11 a reviewer may not write a project''s notes');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT public.t146_as(NULL, NULL);
SELECT is(public.t146_err($$UPDATE public.client_notes SET body = 'server overwrite' WHERE client_id = 'c1460000-0000-0000-0000-000000000001'$$), '42501',
  'E12 the server''s role cannot write a page directly either');
SELECT is(public.t146_call($$SELECT * FROM public.note_save('client', 'c1460000-0000-0000-0000-000000000001', 'memory', 1, 'Paid on time three times.')$$),
  'true/2/Paid on time three times.', 'E13 the server refreshes an AI memory through note_save, from the revision it read');
RESET ROLE;

-- ── F. History ──────────────────────────────────────────────────────────────
SELECT is((SELECT count(*)::int FROM public.edit_history h JOIN public.project_notes n ON n.id = h.entity_id
            WHERE h.entity_type = 'project_notes' AND n.kind = 'shared' AND h.is_financial AND h.via = 'app'), 4,
  'F1 each save and append of a project''s page is in history, as money');
SELECT is((SELECT via FROM public.edit_history WHERE entity_type = 'client_notes' ORDER BY id DESC LIMIT 1), 'system',
  'F2 the server''s refresh is in history with no person');

-- ── G. Failing controls ─────────────────────────────────────────────────────
CREATE FUNCTION public.t146_plant(p_fn regprocedure, p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  d text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(d) - length(replace(d, p_from, ''))) / length(p_from) <> 1 THEN
    RAISE EXCEPTION 'plant: % is not found exactly once in %', p_from, p_fn;
  END IF;
  EXECUTE replace(d, p_from, p_to);
END;
$f$;
SELECT public.t146_plant('public.note_save(text,uuid,text,bigint,text)',
  'WHERE n.project_id = p_id AND n.kind = v_kind AND n.revision = p_base_revision;', 'WHERE n.project_id = p_id AND n.kind = v_kind;');
SET LOCAL ROLE authenticated;
SELECT public.t146_as('14600000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t146_call($$SELECT * FROM public.note_save('project', 'b1460000-0000-0000-0000-000000000001', 'shared', 1, 'Stale text.')$$),
  'true/5/Stale text.', 'G1 control: without the revision test a stale save overwrites the page (E4 would fail)');
RESET ROLE;
SELECT public.t146_plant('public.fn_note_write_guard()', 'IF COALESCE(current_setting(''wilson.note_write'', true), '''') <> ''on'' THEN', 'IF false THEN');
SET LOCAL ROLE authenticated;
SELECT public.t146_as('14600000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t146_err($$UPDATE public.project_notes SET body = 'overwritten' WHERE project_id = 'b1460000-0000-0000-0000-000000000001'$$), 'no refusal',
  'G2 control: without the guard a page is written directly (E6 would fail)');
RESET ROLE;
ALTER POLICY project_notes_select ON public.project_notes USING (
  workspace_id = public.current_workspace_id() AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_notes.project_id));
SET LOCAL ROLE authenticated;
SELECT isnt(public.t146_sees('14600000-0000-0000-0000-000000000004', 'user', $$SELECT count(*)::int FROM public.project_notes$$), 0,
  'G3 control: without the notes rule a reviewer reads them (B5 would fail)');
RESET ROLE;
SELECT public.t146_plant('public.can_access_client_notes(uuid,text)', '(p_kind = ''shared'' AND public.client_managed_by_me(c.id))', 'public.client_managed_by_me(c.id)');
SET LOCAL ROLE authenticated;
SELECT is(public.t146_sees('14600000-0000-0000-0000-000000000003', 'user', $$SELECT count(*)::int FROM public.client_notes$$), 2,
  'G4 control: without the kind test a project''s manager reads the client''s AI memory (C2 would fail)');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
