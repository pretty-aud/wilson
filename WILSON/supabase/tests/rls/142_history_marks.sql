-- =============================================================================
-- 142_history_marks.sql — the assistant, clients and Pipeline, step B (0140): where a change came from, which
-- request made it, and history for six more kinds.
--
-- A. Structure: the two columns and their check, the kinds check both ways, the stamp's place, the grants.
-- B. The mark, through the real recorder: a person's change is app unless the assistant marked it; a person can
--    never be marked scheduled or system; settings before headers; a bad value costs the mark, never the row.
-- C. Scenes, shots, levels, experiences, milestones and task attachments are recorded, under their project.
-- D. A project's sales record is money in history: the money rule reads it, a company manager who does not manage
--    the project does not; client history (no project) is the admins'.
-- E. The resolver: the new kinds by their own project_id, the company's kinds NULL, the older kinds as before.
-- F. Who made a scene or a milestone is stamped by the database.
-- G. my_turn_changes: the caller's own rows of one request, only where the caller may still read the thing.
-- L. project_last_activity: one time per project, for the money audience; scheduled and system writes do not count.
-- H. Failing controls, planted in this rolled-back run (each one a textual plant of the deployed body).
-- =============================================================================

BEGIN;
SELECT plan(62);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('14200000-0000-0000-0000-000000000001'::uuid, 'm1_142@test.local'),
    ('14200000-0000-0000-0000-000000000002'::uuid, 'm2_142@test.local'),
    ('14200000-0000-0000-0000-000000000003'::uuid, 'p_142@test.local'),
    ('14200000-0000-0000-0000-000000000004'::uuid, 'q_142@test.local')) u(id, email)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', '14200000-0000-0000-0000-000000000001', 'manager', 't142_m1', 'Sam', true),
  ('11111111-1111-1111-1111-111111111111', '14200000-0000-0000-0000-000000000002', 'manager', 't142_m2', 'Lee', true),
  ('11111111-1111-1111-1111-111111111111', '14200000-0000-0000-0000-000000000003', 'user', 't142_p', 'Kim', true),
  ('11111111-1111-1111-1111-111111111111', '14200000-0000-0000-0000-000000000004', 'user', 't142_q', 'Dana', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;

-- Made with no signed-in person: nobody is seated by the auto-staffing trigger; seats are given explicitly.
INSERT INTO public.projects (id, workspace_id, title, created_by, is_private) VALUES
  ('b1420000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Billboard', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false),
  ('b1420000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Private', '14200000-0000-0000-0000-000000000002', true),
  ('b1420000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'Zenith', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false),
  ('b1420000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'Acme pitch', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false);
INSERT INTO public.project_members (project_id, user_id, workspace_id, project_role) VALUES
  ('b1420000-0000-0000-0000-000000000001', '14200000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1420000-0000-0000-0000-000000000001', '14200000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1420000-0000-0000-0000-000000000001', '14200000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1420000-0000-0000-0000-000000000002', '14200000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1420000-0000-0000-0000-000000000003', '14200000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1420000-0000-0000-0000-000000000003', '14200000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1420000-0000-0000-0000-000000000004', '14200000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'manager');
INSERT INTO public.tasks (id, project_id, title) VALUES
  ('14200000-0000-0000-0000-0000000000a1', 'b1420000-0000-0000-0000-000000000001', 'Grade the harbour');
INSERT INTO public.assets (id, project_id, name) VALUES
  ('14200000-0000-0000-0000-0000000000a2', 'b1420000-0000-0000-0000-000000000001', 'Mira');

CREATE FUNCTION public.t142_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"service_role"}' ELSE
    json_build_object('sub', p_user, 'role', 'authenticated',
      'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text END, true);
END;
$f$;
-- The marks a caller can set, all at once (empty = not set).
CREATE FUNCTION public.t142_marks(p_surface text, p_turn text, p_headers text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('wilson.surface', COALESCE(p_surface, ''), true);
  PERFORM set_config('wilson.turn_id', COALESCE(p_turn, ''), true);
  PERFORM set_config('request.headers', COALESCE(p_headers, ''), true);
END;
$f$;
-- Billboard's newest history row: its mark, its request, and who.
CREATE FUNCTION public.t142_last() RETURNS text LANGUAGE sql AS $f$
  SELECT via || ':' || COALESCE(turn_id::text, '') FROM public.edit_history
   WHERE entity_type = 'projects' AND entity_id = 'b1420000-0000-0000-0000-000000000001' ORDER BY id DESC LIMIT 1
$f$;
CREATE FUNCTION public.t142_err(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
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
-- One change of Billboard's description, as whoever the claims name, under the given marks.
CREATE FUNCTION public.t142_change(p_text text) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.projects SET description = p_text WHERE id = 'b1420000-0000-0000-0000-000000000001'
$f$;
GRANT EXECUTE ON FUNCTION public.t142_as(uuid, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.t142_marks(text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.t142_change(text) TO authenticated;

-- ── A. Structure ────────────────────────────────────────────────────────────
SELECT is((SELECT string_agg(column_name || ' ' || data_type, ', ' ORDER BY column_name) FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'edit_history' AND column_name IN ('via', 'turn_id')),
  'turn_id uuid, via text', 'A1 edit_history has via (text) and turn_id (uuid)');
SELECT public.t142_marks(NULL, NULL, NULL);
INSERT INTO public.edit_history (workspace_id, entity_type, entity_id, action, diff, project_id, captured_private)
SELECT '11111111-1111-1111-1111-111111111111', k, gen_random_uuid(), 'create', '{"new":{}}', NULL, true
  FROM unnest(ARRAY['scenes','shots','levels','experiences','milestones','task_items','clients','client_links',
                    'project_links','project_deals','project_payments','project_notes','client_notes',
                    'company_notes','slack_channel_links']) k;
SELECT is((SELECT count(DISTINCT entity_type)::int FROM public.edit_history
            WHERE entity_type IN ('scenes','shots','levels','experiences','milestones','task_items','clients',
                                  'client_links','project_links','project_deals','project_payments','project_notes',
                                  'client_notes','company_notes','slack_channel_links')), 15,
  'A2 each of the fifteen new kinds is admitted');
SELECT is(public.t142_err($$INSERT INTO public.edit_history (workspace_id, entity_type, entity_id, action, diff)
          VALUES ('11111111-1111-1111-1111-111111111111', 'not_a_kind', gen_random_uuid(), 'create', '{}')$$),
  '23514', 'A3 and a kind it does not know is still refused');
SELECT is(public.t142_err($$UPDATE public.edit_history SET via = 'bogus'
          WHERE id = (SELECT max(id) FROM public.edit_history)$$),
  '23514', 'A4 via holds only the five values');
SELECT is((SELECT string_agg(tgname, ',' ORDER BY tgname) FROM pg_trigger
            WHERE tgrelid = 'public.edit_history'::regclass AND NOT tgisinternal AND tgtype = 7),
  'trg_edit_history_money,trg_edit_history_stamp', 'A5 two BEFORE INSERT triggers; the stamp fires after the money one');
SELECT ok(NOT has_function_privilege('authenticated', 'public.fn_edit_history_stamp()', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.edit_history_project_of(text,jsonb)', 'EXECUTE')
          AND has_function_privilege('authenticated', 'public.my_turn_changes(uuid)', 'EXECUTE')
          AND NOT has_function_privilege('anon', 'public.my_turn_changes(uuid)', 'EXECUTE'),
  'A6 clients call my_turn_changes, and never the stamp or the resolver');

-- ── B. The mark, through the recorder ──────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT public.t142_as('14200000-0000-0000-0000-000000000003', 'user');
SELECT public.t142_marks(NULL, NULL, NULL);
SELECT public.t142_change('b1');
RESET ROLE;
SELECT is(public.t142_last(), 'app:', 'B1 a person, unmarked: app');
SET LOCAL ROLE authenticated;
SELECT public.t142_marks('assistant', '1420aaaa-0000-0000-0000-000000000001', NULL);
SELECT public.t142_change('b2');
RESET ROLE;
SELECT is(public.t142_last(), 'assistant:1420aaaa-0000-0000-0000-000000000001', 'B2 the assistant in the app, with its request');
SELECT is((SELECT actor_user_id::text FROM public.edit_history WHERE turn_id = '1420aaaa-0000-0000-0000-000000000001'),
  '14200000-0000-0000-0000-000000000003', 'B3 and the actor is still the proven person');
SET LOCAL ROLE authenticated;
SELECT public.t142_marks('assistant_slack', '1420aaaa-0000-0000-0000-000000000002', NULL);
SELECT public.t142_change('b4');
RESET ROLE;
SELECT is(public.t142_last(), 'assistant_slack:1420aaaa-0000-0000-0000-000000000002', 'B4 the assistant in Slack');
SET LOCAL ROLE authenticated;
SELECT public.t142_marks('scheduled', NULL, NULL);
SELECT public.t142_change('b5');
RESET ROLE;
SELECT is(public.t142_last(), 'app:', 'B5 a person cannot mark their own change scheduled');
SET LOCAL ROLE authenticated;
SELECT public.t142_marks('bogus', NULL, NULL);
SELECT public.t142_change('b6');
RESET ROLE;
SELECT is(public.t142_last(), 'app:', 'B6 an unknown mark is app');
SET LOCAL ROLE authenticated;
SELECT public.t142_marks('assistant', 'not-a-uuid', NULL);
SELECT public.t142_change('b7');
RESET ROLE;
SELECT is(public.t142_last(), 'assistant:', 'B7 a request id that is not a uuid is dropped; the row is written');
SET LOCAL ROLE authenticated;
SELECT public.t142_marks(NULL, NULL, '{"x-wilson-surface":"assistant","x-wilson-turn":"1420aaaa-0000-0000-0000-000000000003"}');
SELECT public.t142_change('b8');
RESET ROLE;
SELECT is(public.t142_last(), 'assistant:1420aaaa-0000-0000-0000-000000000003', 'B8 the request headers mark it when the settings do not');
SET LOCAL ROLE authenticated;
SELECT public.t142_marks('assistant_slack', NULL, '{"x-wilson-surface":"assistant","x-wilson-turn":"1420aaaa-0000-0000-0000-000000000004"}');
SELECT public.t142_change('b9');
RESET ROLE;
SELECT is(public.t142_last(), 'assistant_slack:', 'B9 a setting wins over every header');
SET LOCAL ROLE authenticated;
SELECT public.t142_marks(NULL, NULL, '{bad json');
SELECT public.t142_change('b10');
RESET ROLE;
SELECT is((SELECT count(*)::int || ':' || public.t142_last() FROM public.edit_history
            WHERE entity_type = 'projects' AND entity_id = 'b1420000-0000-0000-0000-000000000001'),
  '10:app:', 'B10 malformed headers: still written (the create and nine changes, ten rows), marked app');
SELECT public.t142_as(NULL, NULL);
SELECT public.t142_marks('scheduled', NULL, NULL);
SELECT public.t142_change('b11');
SELECT is(public.t142_last(), 'scheduled:', 'B11 no person, marked scheduled: scheduled');
SELECT public.t142_marks(NULL, NULL, NULL);
SELECT public.t142_change('b12');
SELECT is(public.t142_last(), 'system:', 'B12 no person, no mark: system');

-- ── C. Six more kinds are recorded, under their project ─────────────────────
INSERT INTO public.scenes (id, project_id, name) VALUES ('14200000-0000-0000-0000-0000000000c1', 'b1420000-0000-0000-0000-000000000001', 'Harbour');
UPDATE public.scenes SET name = 'Harbour at dusk' WHERE id = '14200000-0000-0000-0000-0000000000c1';
INSERT INTO public.shots (id, project_id, name) VALUES ('14200000-0000-0000-0000-0000000000c2', 'b1420000-0000-0000-0000-000000000001', 'Wide');
UPDATE public.shots SET name = 'Wide, low' WHERE id = '14200000-0000-0000-0000-0000000000c2';
INSERT INTO public.levels (id, project_id, name) VALUES ('14200000-0000-0000-0000-0000000000c3', 'b1420000-0000-0000-0000-000000000001', 'Dock');
UPDATE public.levels SET name = 'Dock 2' WHERE id = '14200000-0000-0000-0000-0000000000c3';
INSERT INTO public.experiences (id, project_id, name) VALUES ('14200000-0000-0000-0000-0000000000c4', 'b1420000-0000-0000-0000-000000000001', 'Walkthrough');
UPDATE public.experiences SET name = 'Walkthrough 2' WHERE id = '14200000-0000-0000-0000-0000000000c4';
INSERT INTO public.milestones (id, project_id, title) VALUES ('14200000-0000-0000-0000-0000000000c5', 'b1420000-0000-0000-0000-000000000001', 'Picture lock');
UPDATE public.milestones SET title = 'Picture lock, final' WHERE id = '14200000-0000-0000-0000-0000000000c5';
INSERT INTO public.task_items (id, task_id, project_id, entity_type, entity_id) VALUES
  ('14200000-0000-0000-0000-0000000000c6', '14200000-0000-0000-0000-0000000000a1', 'b1420000-0000-0000-0000-000000000001', 'asset', '14200000-0000-0000-0000-0000000000a2');
UPDATE public.task_items SET position = 3 WHERE id = '14200000-0000-0000-0000-0000000000c6';
DELETE FROM public.task_items WHERE id = '14200000-0000-0000-0000-0000000000c6';
DELETE FROM public.milestones WHERE id = '14200000-0000-0000-0000-0000000000c5';
DELETE FROM public.shots WHERE id = '14200000-0000-0000-0000-0000000000c2';
DELETE FROM public.scenes WHERE id = '14200000-0000-0000-0000-0000000000c1';
DELETE FROM public.levels WHERE id = '14200000-0000-0000-0000-0000000000c3';
DELETE FROM public.experiences WHERE id = '14200000-0000-0000-0000-0000000000c4';
CREATE FUNCTION public.t142_trail(p_kind text, p_id uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(action, ',' ORDER BY id) || ':' || bool_and(project_id IS NOT DISTINCT FROM 'b1420000-0000-0000-0000-000000000001'::uuid)::text
    FROM public.edit_history WHERE entity_type = p_kind AND entity_id = p_id
$f$;
SELECT is(public.t142_trail('scenes', '14200000-0000-0000-0000-0000000000c1'), 'create,update,delete:true', 'C1 scenes');
SELECT is(public.t142_trail('shots', '14200000-0000-0000-0000-0000000000c2'), 'create,update,delete:true', 'C2 shots');
SELECT is(public.t142_trail('levels', '14200000-0000-0000-0000-0000000000c3'), 'create,update,delete:true', 'C3 levels');
SELECT is(public.t142_trail('experiences', '14200000-0000-0000-0000-0000000000c4'), 'create,update,delete:true', 'C4 experiences');
SELECT is(public.t142_trail('milestones', '14200000-0000-0000-0000-0000000000c5'), 'create,update,delete:true', 'C5 milestones');
SELECT is(public.t142_trail('task_items', '14200000-0000-0000-0000-0000000000c6'), 'create,update,delete:true', 'C6 task attachments');

-- ── D. A project's sales record is money in history ─────────────────────────
SELECT public.t142_marks(NULL, NULL, NULL);
INSERT INTO public.edit_history (workspace_id, entity_type, entity_id, action, diff, project_id, captured_private, is_financial) VALUES
  ('11111111-1111-1111-1111-111111111111', 'project_deals', '14200000-0000-0000-0000-0000000000d1', 'create', '{"new":{}}', 'b1420000-0000-0000-0000-000000000001', false, false),
  ('11111111-1111-1111-1111-111111111111', 'project_links', '14200000-0000-0000-0000-0000000000d2', 'create', '{"new":{}}', 'b1420000-0000-0000-0000-000000000001', false, false),
  ('11111111-1111-1111-1111-111111111111', 'clients', '14200000-0000-0000-0000-0000000000d3', 'create', '{"new":{}}', NULL, true, false);
SELECT is((SELECT string_agg(entity_type || '=' || is_financial::text, ',' ORDER BY entity_type) FROM public.edit_history
            WHERE entity_id IN ('14200000-0000-0000-0000-0000000000d1', '14200000-0000-0000-0000-0000000000d2', '14200000-0000-0000-0000-0000000000d3')),
  'clients=false,project_deals=true,project_links=false', 'D1 a deal''s history is money; a link''s and a client''s are not');
CREATE FUNCTION public.t142_sees(p_user uuid, p_role text, p_id uuid) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  PERFORM public.t142_as(p_user, p_role);
  SELECT count(*) INTO n FROM public.edit_history WHERE entity_id = p_id;
  RETURN n;
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t142_sees(uuid, text, uuid) TO authenticated;
SET LOCAL ROLE authenticated;
SELECT is(public.t142_sees('14200000-0000-0000-0000-000000000002', 'manager', '14200000-0000-0000-0000-0000000000d1'), 0,
  'D2 a company manager who does not manage Billboard does not read its deal''s history');
SELECT is(public.t142_sees('14200000-0000-0000-0000-000000000001', 'manager', '14200000-0000-0000-0000-0000000000d1'), 1,
  'D3 its manager does');
SELECT is(public.t142_sees('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', '14200000-0000-0000-0000-0000000000d1'), 1,
  'D4 the admin does');
SELECT is(public.t142_sees('14200000-0000-0000-0000-000000000003', 'user', '14200000-0000-0000-0000-0000000000d2'), 0,
  'D5 a basic user reads no history at all, as today');
SELECT is(public.t142_sees('14200000-0000-0000-0000-000000000002', 'manager', '14200000-0000-0000-0000-0000000000d2') || ','
          || public.t142_sees('14200000-0000-0000-0000-000000000002', 'manager', '14200000-0000-0000-0000-0000000000d3') || ','
          || public.t142_sees('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', '14200000-0000-0000-0000-0000000000d3'),
  '1,0,1', 'D6 a link''s history is the project''s; a client''s is the admins''');
RESET ROLE;
SELECT public.t142_as(NULL, NULL);
SELECT public.t142_marks(NULL, NULL, NULL);
UPDATE public.projects SET budget_total = 80000 WHERE id = 'b1420000-0000-0000-0000-000000000001';
CREATE FUNCTION public.t142_budget_rows(p_user uuid, p_role text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  r text;
BEGIN
  PERFORM public.t142_as(p_user, p_role);
  SELECT count(*) FILTER (WHERE diff ? 'budget_total') || '/' || count(*) INTO r FROM public.edit_history
   WHERE entity_type = 'projects' AND entity_id = 'b1420000-0000-0000-0000-000000000001';
  RETURN r;
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t142_budget_rows(uuid, text) TO authenticated;
SET LOCAL ROLE authenticated;
SELECT is(public.t142_budget_rows('14200000-0000-0000-0000-000000000002', 'manager') || ' ' || public.t142_budget_rows('14200000-0000-0000-0000-000000000001', 'manager'),
  '0/12 1/13', 'D7 a change of the old Budget amount is money in history: the company manager who does not manage Billboard reads every other change, its manager reads that one too');
RESET ROLE;

-- ── E. The resolver ─────────────────────────────────────────────────────────
SELECT is((SELECT count(*)::int FROM unnest(ARRAY['scenes','shots','levels','experiences','milestones','task_items',
             'project_links','project_deals','project_payments','project_notes','slack_channel_links']) k
            WHERE public.edit_history_project_of(k, '{"project_id":"b1420000-0000-0000-0000-000000000001"}')
                  = 'b1420000-0000-0000-0000-000000000001'), 11,
  'E1 eleven kinds answer their own project_id');
SELECT is((SELECT count(*)::int FROM unnest(ARRAY['clients','client_links','client_notes','company_notes']) k
            WHERE public.edit_history_project_of(k, '{"project_id":"b1420000-0000-0000-0000-000000000001","id":"b1420000-0000-0000-0000-000000000001"}') IS NULL), 4,
  'E2 the company''s kinds answer no project, whatever the row carries');
SELECT is(public.edit_history_project_of('projects', '{"id":"b1420000-0000-0000-0000-000000000001"}'),
  'b1420000-0000-0000-0000-000000000001'::uuid, 'E3 projects by id, as before');
SELECT is(public.edit_history_project_of('phases', '{"project_id":"b1420000-0000-0000-0000-000000000002"}'),
  'b1420000-0000-0000-0000-000000000002'::uuid, 'E4 phases by project_id, as before');
SELECT is(public.edit_history_project_of('task_links', '{"task_id":"14200000-0000-0000-0000-0000000000a1"}'),
  'b1420000-0000-0000-0000-000000000001'::uuid, 'E5 task links through their task, as before');
SELECT is(public.edit_history_project_of('rate_cards', '{"project_id":"b1420000-0000-0000-0000-000000000001"}'), NULL,
  'E6 rate cards no project, as before');
SELECT is(public.edit_history_project_of('nothing_known', '{"project_id":"b1420000-0000-0000-0000-000000000001"}'), NULL,
  'E7 a kind it does not know: no project (the admins'' alone)');

-- ── F. Who made it ─────────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT public.t142_as('14200000-0000-0000-0000-000000000003', 'user');
SELECT public.t142_marks(NULL, NULL, NULL);
INSERT INTO public.scenes (id, project_id, name) VALUES ('14200000-0000-0000-0000-0000000000f1', 'b1420000-0000-0000-0000-000000000001', 'Pier');
INSERT INTO public.milestones (id, project_id, title) VALUES ('14200000-0000-0000-0000-0000000000f2', 'b1420000-0000-0000-0000-000000000001', 'Delivery');
SELECT public.t142_as('14200000-0000-0000-0000-000000000001', 'manager');
UPDATE public.scenes SET name = 'Pier at night' WHERE id = '14200000-0000-0000-0000-0000000000f1';
RESET ROLE;
SELECT is((SELECT created_by::text FROM public.scenes WHERE id = '14200000-0000-0000-0000-0000000000f1'),
  '14200000-0000-0000-0000-000000000003', 'F1 a scene a person makes is stamped with who made it');
SELECT is((SELECT created_by::text || ',' || updated_by::text FROM public.scenes WHERE id = '14200000-0000-0000-0000-0000000000f1'),
  '14200000-0000-0000-0000-000000000003,14200000-0000-0000-0000-000000000001', 'F2 and with who changed it last');
SELECT is((SELECT created_by::text FROM public.milestones WHERE id = '14200000-0000-0000-0000-0000000000f2'),
  '14200000-0000-0000-0000-000000000003', 'F3 a milestone too');

-- ── G. my_turn_changes ─────────────────────────────────────────────────────
SELECT public.t142_as(NULL, NULL);
SELECT public.t142_marks('assistant', '1420aaaa-0000-0000-0000-000000000009', NULL);
INSERT INTO public.edit_history (workspace_id, entity_type, entity_id, actor_user_id, action, diff, project_id, captured_private) VALUES
  ('11111111-1111-1111-1111-111111111111', 'tasks', 'e1420000-0000-0000-0000-000000000001', '14200000-0000-0000-0000-000000000003', 'update', '{"title":{"old":"a","new":"b"}}', 'b1420000-0000-0000-0000-000000000001', false),
  ('11111111-1111-1111-1111-111111111111', 'tasks', 'e1420000-0000-0000-0000-000000000002', '14200000-0000-0000-0000-000000000004', 'update', '{"title":{"old":"a","new":"b"}}', 'b1420000-0000-0000-0000-000000000001', false),
  ('11111111-1111-1111-1111-111111111111', 'tasks', 'e1420000-0000-0000-0000-000000000003', '14200000-0000-0000-0000-000000000003', 'update', '{"title":{"old":"a","new":"b"}}', 'b1420000-0000-0000-0000-000000000002', true),
  ('11111111-1111-1111-1111-111111111111', 'company_notes', 'e1420000-0000-0000-0000-000000000004', '14200000-0000-0000-0000-000000000003', 'update', '{"body":{"old":"a","new":"b"}}', NULL, true),
  ('22222222-2222-2222-2222-222222222222', 'tasks', 'e1420000-0000-0000-0000-000000000005', '14200000-0000-0000-0000-000000000003', 'update', '{"title":{"old":"a","new":"b"}}', 'bbbb2222-0000-0000-0000-000000000001', false),
  ('11111111-1111-1111-1111-111111111111', 'company_notes', 'e1420000-0000-0000-0000-000000000007', '14200000-0000-0000-0000-000000000001', 'update', '{"body":{"old":"a","new":"b"}}', NULL, true),
  ('11111111-1111-1111-1111-111111111111', 'project_deals', 'e1420000-0000-0000-0000-000000000008', '14200000-0000-0000-0000-000000000003', 'update', '{"bid_budget":{"old":1,"new":2}}', 'b1420000-0000-0000-0000-000000000001', false),
  ('11111111-1111-1111-1111-111111111111', 'project_deals', 'e1420000-0000-0000-0000-000000000009', '14200000-0000-0000-0000-000000000001', 'update', '{"bid_budget":{"old":1,"new":2}}', 'b1420000-0000-0000-0000-000000000001', false);
SELECT public.t142_marks('assistant', '1420aaaa-0000-0000-0000-000000000008', NULL);
INSERT INTO public.edit_history (workspace_id, entity_type, entity_id, actor_user_id, action, diff, project_id, captured_private) VALUES
  ('11111111-1111-1111-1111-111111111111', 'tasks', 'e1420000-0000-0000-0000-000000000006', '14200000-0000-0000-0000-000000000003', 'update', '{"title":{"old":"a","new":"b"}}', 'b1420000-0000-0000-0000-000000000001', false);
SELECT public.t142_marks(NULL, NULL, NULL);
CREATE FUNCTION public.t142_turn(p_user uuid, p_role text, p_turn uuid, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  r text;
BEGIN
  PERFORM public.t142_as(p_user, p_role, p_ws);
  SELECT COALESCE(string_agg(right(t.entity_id::text, 2), ',' ORDER BY t.id), '') INTO r FROM public.my_turn_changes(p_turn) t;
  RETURN r;
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t142_turn(uuid, text, uuid, uuid) TO authenticated;
SET LOCAL ROLE authenticated;
SELECT is(public.t142_turn('14200000-0000-0000-0000-000000000003', 'user', '1420aaaa-0000-0000-0000-000000000009'), '01',
  'G1 a basic user gets their own row on a project they can open; not the private project''s, not the company notes'', not a money row, not another company''s');
SELECT is(public.t142_turn('14200000-0000-0000-0000-000000000004', 'user', '1420aaaa-0000-0000-0000-000000000009'), '02',
  'G2 another person with the same request id gets only their own');
SELECT is(public.t142_turn('14200000-0000-0000-0000-000000000001', 'manager', '1420aaaa-0000-0000-0000-000000000009'), '07,09',
  'G3 a company manager who manages Billboard: their company notes change and their deal change');
SELECT is(public.t142_turn('14200000-0000-0000-0000-000000000003', 'user', '1420aaaa-0000-0000-0000-0000000000ff'), '',
  'G4 a request with no rows: nothing');
SELECT is(public.t142_turn('14200000-0000-0000-0000-000000000003', 'user', '1420aaaa-0000-0000-0000-000000000009', '22222222-2222-2222-2222-222222222222'), '',
  'G5 a token naming another company: nothing');
SELECT is(public.t142_turn('14200000-0000-0000-0000-000000000003', 'user', NULL), '', 'G6 no request id: nothing');
RESET ROLE;
SELECT public.t142_as(NULL, NULL);
UPDATE public.workspace_members SET is_active = false
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111' AND user_id = '14200000-0000-0000-0000-000000000003';
SET LOCAL ROLE authenticated;
SELECT is(public.t142_turn('14200000-0000-0000-0000-000000000003', 'user', '1420aaaa-0000-0000-0000-000000000009'), '',
  'G7 a member who has left: nothing');
RESET ROLE;
SELECT public.t142_as(NULL, NULL);
UPDATE public.workspace_members SET is_active = true
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111' AND user_id = '14200000-0000-0000-0000-000000000003';

-- ── L. project_last_activity ───────────────────────────────────────────────
-- Zenith: a person's change five days ago; a scheduled one a day ago; a system one two days ago.
SELECT public.t142_as(NULL, NULL);
DELETE FROM public.edit_history WHERE project_id = 'b1420000-0000-0000-0000-000000000003';
SELECT public.t142_marks(NULL, NULL, NULL);
INSERT INTO public.edit_history (workspace_id, entity_type, entity_id, actor_user_id, action, diff, project_id, captured_private, created_at) VALUES
  ('11111111-1111-1111-1111-111111111111', 'tasks', gen_random_uuid(), '14200000-0000-0000-0000-000000000003', 'update', '{"title":{"old":"a","new":"b"}}', 'b1420000-0000-0000-0000-000000000003', false, now() - interval '5 days'),
  ('11111111-1111-1111-1111-111111111111', 'tasks', gen_random_uuid(), NULL, 'update', '{"title":{"old":"b","new":"c"}}', 'b1420000-0000-0000-0000-000000000003', false, now() - interval '2 days');
SELECT public.t142_marks('scheduled', NULL, NULL);
INSERT INTO public.edit_history (workspace_id, entity_type, entity_id, actor_user_id, action, diff, project_id, captured_private, created_at) VALUES
  ('11111111-1111-1111-1111-111111111111', 'tasks', gen_random_uuid(), NULL, 'update', '{"title":{"old":"c","new":"d"}}', 'b1420000-0000-0000-0000-000000000003', false, now() - interval '1 day');
SELECT public.t142_marks(NULL, NULL, NULL);
DELETE FROM public.edit_history WHERE project_id = 'b1420000-0000-0000-0000-000000000004';
CREATE FUNCTION public.t142_last_activity(p_user uuid, p_role text, p_projects uuid[]) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  r text;
BEGIN
  PERFORM public.t142_as(p_user, p_role);
  SELECT COALESCE(string_agg(right(a.project_id::text, 2) || '=' ||
           CASE WHEN a.last_change_at = now() - interval '5 days' THEN 'five days ago'
                WHEN a.last_change_at = (SELECT p.updated_at FROM public.projects p WHERE p.id = a.project_id) THEN 'its row'
                ELSE a.last_change_at::text END, ',' ORDER BY a.project_id), '') INTO r
    FROM public.project_last_activity(p_projects) a;
  RETURN r;
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t142_last_activity(uuid, text, uuid[]) TO authenticated;
SET LOCAL ROLE authenticated;
SELECT is(public.t142_last_activity('14200000-0000-0000-0000-000000000001', 'manager', ARRAY['b1420000-0000-0000-0000-000000000003'::uuid]),
  '03=five days ago', 'L1 its manager: the last change by a person, not the scheduled or system ones after it');
SELECT is(public.t142_last_activity('14200000-0000-0000-0000-000000000001', 'manager', ARRAY['b1420000-0000-0000-0000-000000000004'::uuid]),
  '04=its row', 'L2 with no person''s history left: the project row''s own time');
SELECT is(public.t142_last_activity('14200000-0000-0000-0000-000000000002', 'manager', ARRAY['b1420000-0000-0000-0000-000000000003'::uuid, 'b1420000-0000-0000-0000-000000000004'::uuid]),
  '', 'L3 a company manager who manages neither: nothing');
SELECT is(public.t142_last_activity('14200000-0000-0000-0000-000000000003', 'user', ARRAY['b1420000-0000-0000-0000-000000000003'::uuid]),
  '', 'L4 a member seat: nothing');
SELECT is(public.t142_err($$SELECT * FROM public.project_last_activity(array_fill('b1420000-0000-0000-0000-000000000003'::uuid, ARRAY[501]))$$),
  '22023', 'L5 at most 500 projects a call');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT is((SELECT count(*)::int FROM public.project_last_activity(ARRAY['b1420000-0000-0000-0000-000000000003'::uuid, 'b1420000-0000-0000-0000-000000000004'::uuid])), 2,
  'L6 the server gets every project it names');
RESET ROLE;

-- ── H. Failing controls ─────────────────────────────────────────────────────
-- Each control plants one change into the deployed body (pg_get_functiondef, then one exact replacement) and shows
-- the probe above that would go red. All of it is rolled back with the suite.
CREATE FUNCTION public.t142_plant(p_fn regprocedure, p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  d text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(d) - length(replace(d, p_from, ''))) / length(p_from) <> 1 THEN
    RAISE EXCEPTION 'plant: % is not found exactly once in %', p_from, p_fn;
  END IF;
  EXECUTE replace(d, p_from, p_to);
END;
$f$;
SELECT public.t142_plant('public.fn_edit_history_stamp()',
                         'CASE WHEN v_surface IN (''assistant'', ''assistant_slack'') THEN v_surface ELSE ''app'' END',
                         'CASE WHEN v_surface IN (''assistant'', ''assistant_slack'', ''scheduled'') THEN v_surface ELSE ''app'' END');
SET LOCAL ROLE authenticated;
SELECT public.t142_as('14200000-0000-0000-0000-000000000003', 'user');
SELECT public.t142_marks('scheduled', NULL, NULL);
SELECT public.t142_change('h1');
RESET ROLE;
SELECT is(public.t142_last(), 'scheduled:', 'H1 control: without the actor test a person''s change reads scheduled (B5 would fail)');
SELECT public.t142_plant('public.fn_edit_history_stamp()', 'NEW.is_financial := true;', 'NULL;');
SELECT public.t142_as(NULL, NULL);
SELECT public.t142_marks(NULL, NULL, NULL);
INSERT INTO public.edit_history (workspace_id, entity_type, entity_id, action, diff, project_id, captured_private, is_financial) VALUES
  ('11111111-1111-1111-1111-111111111111', 'project_deals', '14200000-0000-0000-0000-0000000000e9', 'create', '{"new":{}}', 'b1420000-0000-0000-0000-000000000001', false, false);
SET LOCAL ROLE authenticated;
SELECT is(public.t142_sees('14200000-0000-0000-0000-000000000002', 'manager', '14200000-0000-0000-0000-0000000000e9'), 1,
  'H2 control: without the money flag the company manager reads the deal''s history (D2 would fail)');
RESET ROLE;
SELECT public.t142_plant('public.my_turn_changes(uuid)', 'AND h.actor_user_id = v_me', '');
SET LOCAL ROLE authenticated;
SELECT is(public.t142_turn('14200000-0000-0000-0000-000000000003', 'user', '1420aaaa-0000-0000-0000-000000000009'), '01,02',
  'H3 control: without the actor test another person''s change shows (G1 would fail)');
RESET ROLE;
SELECT public.t142_plant('public.my_turn_changes(uuid)', 'AND public.passes_project_privacy(p.id));', ');');
SET LOCAL ROLE authenticated;
SELECT is(public.t142_turn('14200000-0000-0000-0000-000000000003', 'user', '1420aaaa-0000-0000-0000-000000000009'), '01,02,03',
  'H4 control: without the privacy test the private project''s row shows too (G1 would fail)');
RESET ROLE;
SELECT public.t142_plant('public.my_turn_changes(uuid)', 'IF v_ok AND r.h_money THEN', 'IF false THEN');
SET LOCAL ROLE authenticated;
SELECT is(public.t142_turn('14200000-0000-0000-0000-000000000003', 'user', '1420aaaa-0000-0000-0000-000000000009'), '01,02,03,08,09',
  'H5 control: without the money arm a money row shows to a member seat (G1 would fail)');
RESET ROLE;
SELECT public.t142_plant('public.project_last_activity(uuid[])', '(v_server OR public.can_access_project_deal(p.id))', 'true');
SET LOCAL ROLE authenticated;
SELECT is(public.t142_last_activity('14200000-0000-0000-0000-000000000002', 'manager', ARRAY['b1420000-0000-0000-0000-000000000003'::uuid]),
  '03=five days ago', 'H6 control: without the money rule the company manager gets the time (L3 would fail)');
RESET ROLE;
SELECT public.t142_plant('public.edit_history_project_of(text,jsonb)', 'WHEN ''scenes'', ''shots''', 'WHEN ''no_scenes'', ''shots''');
INSERT INTO public.scenes (id, project_id, name) VALUES ('14200000-0000-0000-0000-0000000000e5', 'b1420000-0000-0000-0000-000000000001', 'Control');
SELECT is((SELECT project_id FROM public.edit_history WHERE entity_type = 'scenes' AND entity_id = '14200000-0000-0000-0000-0000000000e5'), NULL,
  'H7 control: without the arm a scene''s history has no project (C1 would fail)');
ALTER TABLE public.edit_history DROP CONSTRAINT edit_history_entity_type_check;
ALTER TABLE public.edit_history ADD CONSTRAINT edit_history_entity_type_check CHECK (entity_type <> 'scenes') NOT VALID;
INSERT INTO public.scenes (id, project_id, name) VALUES ('14200000-0000-0000-0000-0000000000e6', 'b1420000-0000-0000-0000-000000000001', 'Control 2');
SELECT is((SELECT count(*)::int FROM public.edit_history WHERE entity_id = '14200000-0000-0000-0000-0000000000e6'), 0,
  'H8 control: a name the check refuses is lost without an error (C1 counts it)');

SELECT * FROM finish();
ROLLBACK;
