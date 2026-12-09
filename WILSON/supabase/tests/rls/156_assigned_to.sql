-- pgTAP 156: "assigned to", "yours", the list of projects with no team, the
-- task-link address check, and the rules 0150 restated (migration 0150).
--
-- Every assertion here holds both before and after 0151: the reviewer's new
-- rights are suite 157's, the no-team rule suite 158's. What a reviewer is
-- refused in BOTH states (trash an asset, change another's task, delete a
-- scene, add a link to another's task, hand their own task away) is asserted
-- by its RESULT (the row unchanged), so the same probe holds whichever of the
-- two answers (no row, or an error) the database gives.
BEGIN;
SELECT plan(49);

-- ── fixture: two companies; in A an admin, a company manager, five company
--    users, an inactive admin; projects with a team, with none, private,
--    in the Trash, a personal space; in B one admin and one project. ───────────
INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
                        aud, role, instance_id, created_at, updated_at)
SELECT u.id, u.email, '', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('15600000-0000-4000-8000-000000000101'::uuid, 'a156-admin@test.local'),
    ('15600000-0000-4000-8000-000000000102'::uuid, 'a156-manager@test.local'),
    ('15600000-0000-4000-8000-000000000103'::uuid, 'a156-user@test.local'),
    ('15600000-0000-4000-8000-000000000104'::uuid, 'a156-leaver@test.local'),
    ('15600000-0000-4000-8000-000000000105'::uuid, 'a156-gone@test.local'),
    ('15600000-0000-4000-8000-000000000106'::uuid, 'a156-inactive@test.local'),
    ('15600000-0000-4000-8000-000000000107'::uuid, 'a156-admin-off@test.local'),
    ('15600000-0000-4000-8000-000000000108'::uuid, 'a156-reviewer@test.local'),
    ('15600000-0000-4000-8000-000000000109'::uuid, 'b156-admin@test.local'),
    ('15600000-0000-4000-8000-00000000010a'::uuid, 'a156-noseat@test.local')
  ) AS u(id, email)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.workspaces (id, name, slug) VALUES
  ('15600000-0000-4000-8000-0000000000a1', 'Acme 156', 'acme-156'),
  ('15600000-0000-4000-8000-0000000000b1', 'Zenith 156', 'zenith-156');

INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active) VALUES
  ('15600000-0000-4000-8000-0000000000a1', '15600000-0000-4000-8000-000000000101', 'admin',   'a156_admin',     'Sam',   true),
  ('15600000-0000-4000-8000-0000000000a1', '15600000-0000-4000-8000-000000000102', 'manager', 'a156_manager',   'Lee',   true),
  ('15600000-0000-4000-8000-0000000000a1', '15600000-0000-4000-8000-000000000103', 'user',    'a156_user',      'Kim',   true),
  ('15600000-0000-4000-8000-0000000000a1', '15600000-0000-4000-8000-000000000104', 'user',    'a156_leaver',    'Dana',  true),
  ('15600000-0000-4000-8000-0000000000a1', '15600000-0000-4000-8000-000000000105', 'user',    'a156_gone',      'Gone',  true),
  ('15600000-0000-4000-8000-0000000000a1', '15600000-0000-4000-8000-000000000106', 'user',    'a156_inactive',  'Off',   false),
  ('15600000-0000-4000-8000-0000000000a1', '15600000-0000-4000-8000-000000000107', 'admin',   'a156_admin_off', 'Off 2', false),
  ('15600000-0000-4000-8000-0000000000a1', '15600000-0000-4000-8000-000000000108', 'user',    'a156_reviewer',  'Rev',   true),
  ('15600000-0000-4000-8000-0000000000a1', '15600000-0000-4000-8000-00000000010a', 'user',    'a156_noseat',    'Nos',   true),
  ('15600000-0000-4000-8000-0000000000b1', '15600000-0000-4000-8000-000000000109', 'admin',   'b156_admin',     'Zed',   true);

INSERT INTO public.projects (id, workspace_id, title, is_private, created_by, deleted_at, personal_owner_id) VALUES
  ('15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Billboard (team)',     false, '15600000-0000-4000-8000-000000000101', NULL,  NULL),
  ('15600000-0000-4000-8000-000000000202', '15600000-0000-4000-8000-0000000000a1', 'Acme (no team)',       false, '15600000-0000-4000-8000-000000000101', NULL,  NULL),
  ('15600000-0000-4000-8000-000000000203', '15600000-0000-4000-8000-0000000000a1', 'Acme (no team, private)', true, '15600000-0000-4000-8000-000000000101', NULL, NULL),
  ('15600000-0000-4000-8000-000000000204', '15600000-0000-4000-8000-0000000000a1', 'Acme (no team, Trash)', false, '15600000-0000-4000-8000-000000000101', now(), NULL),
  ('15600000-0000-4000-8000-000000000205', '15600000-0000-4000-8000-0000000000a1', 'Kim''s space',         true,  '15600000-0000-4000-8000-000000000103', NULL,  '15600000-0000-4000-8000-000000000103'),
  ('15600000-0000-4000-8000-000000000206', '15600000-0000-4000-8000-0000000000b1', 'Zenith (no team)',     false, '15600000-0000-4000-8000-000000000109', NULL,  NULL);

INSERT INTO public.project_members (project_id, user_id, project_role) VALUES
  ('15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-000000000103', 'member'),
  ('15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-000000000108', 'reviewer'),
  ('15600000-0000-4000-8000-000000000205', '15600000-0000-4000-8000-000000000103', 'manager');

INSERT INTO public.assets (id, project_id, workspace_id, name, created_by) VALUES
  ('15600000-0000-4000-8000-000000000301', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Hero car', NULL),
  ('15600000-0000-4000-8000-000000000302', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Made by Kim', '15600000-0000-4000-8000-000000000103'),
  ('15600000-0000-4000-8000-000000000303', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Leaver''s', NULL);
INSERT INTO public.scenes (id, project_id, workspace_id, name) VALUES
  ('15600000-0000-4000-8000-000000000401', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Opening'),
  ('15600000-0000-4000-8000-000000000403', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Leaver''s');
INSERT INTO public.shots (id, project_id, workspace_id, name) VALUES
  ('15600000-0000-4000-8000-000000000501', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Wide'),
  ('15600000-0000-4000-8000-000000000503', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Leaver''s');
INSERT INTO public.levels (id, project_id, workspace_id, name) VALUES
  ('15600000-0000-4000-8000-000000000601', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Dock'),
  ('15600000-0000-4000-8000-000000000603', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Leaver''s');
INSERT INTO public.experiences (id, project_id, workspace_id, name) VALUES
  ('15600000-0000-4000-8000-000000000701', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Lobby'),
  ('15600000-0000-4000-8000-000000000703', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Leaver''s'),
  ('15600000-0000-4000-8000-000000000705', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Gone''s');
INSERT INTO public.tasks (id, project_id, workspace_id, title, assignee_id) VALUES
  ('15600000-0000-4000-8000-000000000801', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Kim''s task', '15600000-0000-4000-8000-000000000103'),
  ('15600000-0000-4000-8000-000000000802', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Nobody''s task', NULL),
  ('15600000-0000-4000-8000-000000000803', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'Rev''s task', '15600000-0000-4000-8000-000000000108');
-- Kim's task is attached to the asset Kim made: neither makes the asset Kim's.
INSERT INTO public.task_items (task_id, project_id, workspace_id, entity_type, entity_id) VALUES
  ('15600000-0000-4000-8000-000000000801', '15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1',
   'asset', '15600000-0000-4000-8000-000000000302');

CREATE FUNCTION pg_temp.as156(p_user uuid, p_ws uuid, p_role text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated',
                      'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text, true);
$f$;

-- ── 1-7: what 0150 made ──────────────────────────────────────────────────────
SELECT is((SELECT count(*)::int FROM information_schema.columns
            WHERE table_schema = 'public' AND column_name = 'assignee_id' AND data_type = 'uuid' AND is_nullable = 'YES'
              AND table_name IN ('assets', 'scenes', 'shots', 'levels', 'experiences')),
  5, 'assets, scenes, shots, levels and experiences each have a nullable assignee_id'); -- 1
SELECT is((SELECT count(*)::int FROM pg_constraint c
            WHERE c.contype = 'f' AND c.confrelid = 'public.workspace_members'::regclass AND c.confdeltype = 'n'
              AND c.conname IN ('assets_assignee_member_fkey', 'scenes_assignee_member_fkey', 'shots_assignee_member_fkey',
                                'levels_assignee_member_fkey', 'experiences_assignee_member_fkey')
              AND cardinality(c.confdelsetcols) = 1
              AND (SELECT attname FROM pg_attribute WHERE attrelid = c.conrelid AND attnum = c.confdelsetcols[1]) = 'assignee_id'),
  5, 'each assignee is a member of the row''s company, and only assignee_id empties when the membership row goes'); -- 2
SELECT is((SELECT count(*)::int FROM pg_trigger
            WHERE NOT tgisinternal AND tgfoid = 'public.fn_assignee_active_guard()'::regprocedure),
  5, 'the active-assignee guard is on the five tables'); -- 3
SELECT ok(EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgrelid = 'public.workspace_members'::regclass
                     AND tgfoid = 'public.fn_workspace_members_assignee_clear()'::regprocedure),
  'leaving the company empties the five columns (trigger on workspace_members)'); -- 4
SELECT ok(NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.is_own_item(text, uuid)'::regprocedure)
          AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.projects_without_team()'::regprocedure)
          AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.can_write_production_items(uuid)'::regprocedure),
  'is_own_item is INVOKER; projects_without_team and can_write_production_items are DEFINER'); -- 5
SELECT ok(NOT (has_function_privilege('anon', 'public.is_own_item(text, uuid)', 'EXECUTE')
            OR has_function_privilege('anon', 'public.projects_without_team()', 'EXECUTE')
            OR has_function_privilege('anon', 'public.can_write_production_items(uuid)', 'EXECUTE')
            OR has_function_privilege('authenticated', 'public.fn_assignee_active_guard()', 'EXECUTE')
            OR has_function_privilege('authenticated', 'public.fn_workspace_members_assignee_clear()', 'EXECUTE')),
  'anon runs none of them; no client runs the two trigger functions'); -- 6
SELECT ok(has_function_privilege('authenticated', 'public.is_own_item(text, uuid)', 'EXECUTE')
          AND has_function_privilege('authenticated', 'public.projects_without_team()', 'EXECUTE')
          AND has_function_privilege('authenticated', 'public.can_write_production_items(uuid)', 'EXECUTE'),
  'a signed-in person may call the three readers'); -- 7

-- ── 8-13: who can be assigned ─────────────────────────────────────────────────
SELECT lives_ok($$UPDATE public.assets SET assignee_id = '15600000-0000-4000-8000-000000000103'
                   WHERE id = '15600000-0000-4000-8000-000000000301'$$,
  'an active member of the company can be assigned an asset'); -- 8
SELECT throws_ok($$UPDATE public.scenes SET assignee_id = '15600000-0000-4000-8000-000000000109'
                    WHERE id = '15600000-0000-4000-8000-000000000401'$$,
  '23503'::char(5), NULL, 'a member of ANOTHER company cannot be assigned a scene'); -- 9
SELECT throws_ok($$UPDATE public.shots SET assignee_id = '15600000-0000-4000-8000-000000000106'
                    WHERE id = '15600000-0000-4000-8000-000000000501'$$,
  '23514'::char(5), 'That person is no longer in this company.', 'an INACTIVE member cannot be assigned a shot'); -- 10
SELECT throws_ok($$UPDATE public.levels SET assignee_id = '15600000-0000-4000-8000-0000000009ff'
                    WHERE id = '15600000-0000-4000-8000-000000000601'$$,
  '23503'::char(5), NULL, 'someone who is no member at all cannot be assigned a level'); -- 11
SELECT throws_ok($$INSERT INTO public.experiences (project_id, workspace_id, name, assignee_id) VALUES
                     ('15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-0000000000a1', 'x',
                      '15600000-0000-4000-8000-000000000106')$$,
  '23514'::char(5), NULL, 'an inactive member cannot be assigned on INSERT either'); -- 12
SELECT ok(EXISTS (SELECT 1 FROM public.edit_history
                   WHERE entity_type = 'assets' AND entity_id = '15600000-0000-4000-8000-000000000301'
                     AND action = 'update' AND diff ? 'assignee_id'),
  'the asset''s history records the change of assignee like any other field'); -- 13

-- ── 14-21: "yours" ─────────────────────────────────────────────────────────────
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000103', '15600000-0000-4000-8000-0000000000a1', 'user');
SET LOCAL ROLE authenticated;
SELECT is(public.is_own_item('asset', '15600000-0000-4000-8000-000000000301'), true,
  'an asset assigned to you is yours'); -- 14
SELECT is(public.is_own_item('task', '15600000-0000-4000-8000-000000000801'), true,
  'a task whose assignee you are is yours'); -- 15
SELECT is(public.is_own_item('task', '15600000-0000-4000-8000-000000000802'), false,
  'a task with no assignee is not yours'); -- 16
SELECT ok((SELECT created_by FROM public.assets WHERE id = '15600000-0000-4000-8000-000000000302') = '15600000-0000-4000-8000-000000000103'
          AND EXISTS (SELECT 1 FROM public.task_items WHERE task_id = '15600000-0000-4000-8000-000000000801'
                                                        AND entity_id = '15600000-0000-4000-8000-000000000302')
          AND NOT public.is_own_item('asset', '15600000-0000-4000-8000-000000000302'),
  'an asset you made, assigned to nobody, with your task attached to it, is NOT yours'); -- 17
SELECT is(public.is_own_item('scene', '15600000-0000-4000-8000-000000000401'), false,
  'a scene assigned to nobody is not yours'); -- 18
SELECT throws_ok($$SELECT public.is_own_item('budget', '15600000-0000-4000-8000-000000000301')$$,
  '22023'::char(5), NULL, 'an unknown kind is refused, not answered false'); -- 19
RESET ROLE;
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000109', '15600000-0000-4000-8000-0000000000b1', 'admin');
SET LOCAL ROLE authenticated;
SELECT is(public.is_own_item('asset', '15600000-0000-4000-8000-000000000301'), false,
  'another company''s admin gets false for a row they cannot read'); -- 20
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(public.is_own_item('asset', '15600000-0000-4000-8000-000000000301'), false,
  'with no signed-in person the answer is false (the service role must call it as the person)'); -- 21

-- ── 22-25: leaving the company empties the field ─────────────────────────────────
-- An admin of the company deactivates and removes members, as in the app (the
-- membership guard reads the claims, and trusts an admin of the row's company).
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000101', '15600000-0000-4000-8000-0000000000a1', 'admin');
UPDATE public.assets      SET assignee_id = '15600000-0000-4000-8000-000000000104' WHERE id = '15600000-0000-4000-8000-000000000303';
UPDATE public.scenes      SET assignee_id = '15600000-0000-4000-8000-000000000104' WHERE id = '15600000-0000-4000-8000-000000000403';
UPDATE public.shots       SET assignee_id = '15600000-0000-4000-8000-000000000104' WHERE id = '15600000-0000-4000-8000-000000000503';
UPDATE public.levels      SET assignee_id = '15600000-0000-4000-8000-000000000104' WHERE id = '15600000-0000-4000-8000-000000000603';
UPDATE public.experiences SET assignee_id = '15600000-0000-4000-8000-000000000104' WHERE id = '15600000-0000-4000-8000-000000000703';
UPDATE public.experiences SET assignee_id = '15600000-0000-4000-8000-000000000105' WHERE id = '15600000-0000-4000-8000-000000000705';
UPDATE public.workspace_members SET is_active = false
 WHERE workspace_id = '15600000-0000-4000-8000-0000000000a1' AND user_id = '15600000-0000-4000-8000-000000000104';
SELECT is((SELECT (SELECT count(*) FROM public.assets      WHERE assignee_id = '15600000-0000-4000-8000-000000000104')
                + (SELECT count(*) FROM public.scenes      WHERE assignee_id = '15600000-0000-4000-8000-000000000104')
                + (SELECT count(*) FROM public.shots       WHERE assignee_id = '15600000-0000-4000-8000-000000000104')
                + (SELECT count(*) FROM public.levels      WHERE assignee_id = '15600000-0000-4000-8000-000000000104')
                + (SELECT count(*) FROM public.experiences WHERE assignee_id = '15600000-0000-4000-8000-000000000104'))::int,
  0, 'a member who is deactivated is no longer assigned anything, in all five tables'); -- 22
SELECT is((SELECT assignee_id FROM public.assets WHERE id = '15600000-0000-4000-8000-000000000301'),
  '15600000-0000-4000-8000-000000000103'::uuid, 'other people''s assignments are untouched'); -- 23
UPDATE public.workspace_members SET is_active = true
 WHERE workspace_id = '15600000-0000-4000-8000-0000000000a1' AND user_id = '15600000-0000-4000-8000-000000000104';
SELECT is((SELECT assignee_id FROM public.levels WHERE id = '15600000-0000-4000-8000-000000000603'), NULL::uuid,
  'coming back does not put the assignments back'); -- 24
DELETE FROM public.workspace_members
 WHERE workspace_id = '15600000-0000-4000-8000-0000000000a1' AND user_id = '15600000-0000-4000-8000-000000000105';
SELECT is((SELECT assignee_id FROM public.experiences WHERE id = '15600000-0000-4000-8000-000000000705'), NULL::uuid,
  'a membership row removed empties the field, and the experience stays'); -- 25

-- ── 26-30: the projects with no team, for an admin ───────────────────────────────
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000101', '15600000-0000-4000-8000-0000000000a1', 'admin');
SET LOCAL ROLE authenticated;
SELECT is((SELECT array_agg(id ORDER BY id) FROM public.projects_without_team()),
  ARRAY['15600000-0000-4000-8000-000000000202', '15600000-0000-4000-8000-000000000203']::uuid[],
  'an admin gets the live projects with no seat, private ones included; not the one with a team, the Trash, a personal space or another company'); -- 26
RESET ROLE;
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000102', '15600000-0000-4000-8000-0000000000a1', 'manager');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT * FROM public.projects_without_team()$$, '42501'::char(5), NULL,
  'a company manager is refused the list'); -- 27
RESET ROLE;
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000103', '15600000-0000-4000-8000-0000000000a1', 'user');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT * FROM public.projects_without_team()$$, '42501'::char(5), NULL,
  'a company user is refused the list'); -- 28
RESET ROLE;
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000107', '15600000-0000-4000-8000-0000000000a1', 'admin');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT * FROM public.projects_without_team()$$, '42501'::char(5), NULL,
  'an admin whose membership is inactive is refused, whatever the token says'); -- 29
RESET ROLE;
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000109', '15600000-0000-4000-8000-0000000000b1', 'admin');
SET LOCAL ROLE authenticated;
SELECT is((SELECT array_agg(id ORDER BY id) FROM public.projects_without_team()),
  ARRAY['15600000-0000-4000-8000-000000000206']::uuid[], 'another company''s admin gets only their own company''s'); -- 30
RESET ROLE;

-- ── 31-34: a task link's address ────────────────────────────────────────────────
SELECT throws_ok($$INSERT INTO public.task_links (task_id, url) VALUES ('15600000-0000-4000-8000-000000000802', 'javascript:alert(1)')$$,
  '23514'::char(5), NULL, 'an address that is not http or https is refused'); -- 31
SELECT lives_ok($$INSERT INTO public.task_links (task_id, label, url) VALUES ('15600000-0000-4000-8000-000000000802', 'Brief', 'https://acme.example/brief')$$,
  'an https address is taken'); -- 32
SELECT throws_ok($$INSERT INTO public.task_links (task_id, url) VALUES ('15600000-0000-4000-8000-000000000802', 'https://acme.example/a b')$$,
  '23514'::char(5), NULL, 'an address with a space is refused'); -- 33
SELECT throws_ok(format($$INSERT INTO public.task_links (task_id, url) VALUES ('15600000-0000-4000-8000-000000000802', 'https://%s')$$, repeat('a', 1995)),
  '23514'::char(5), NULL, 'an address over 2000 characters is refused'); -- 34

-- ── 35-38: the rules 0150 restated ────────────────────────────────────────────────
SELECT is((SELECT count(*)::int FROM pg_policies
            WHERE schemaname = 'public'
              AND tablename IN ('assets', 'scenes', 'shots', 'levels', 'experiences', 'tasks', 'task_links')),
  28, 'the seven tables keep four rules each: nothing added, nothing dropped'); -- 35
SELECT is((SELECT count(*)::int FROM (
            SELECT policyname, qual AS t FROM pg_policies WHERE schemaname = 'public'
               AND tablename IN ('assets', 'scenes', 'shots', 'levels', 'experiences', 'tasks', 'task_links')
            UNION ALL
            SELECT policyname, with_check FROM pg_policies WHERE schemaname = 'public'
               AND tablename IN ('assets', 'scenes', 'shots', 'levels', 'experiences', 'tasks', 'task_links')) x
            WHERE x.t LIKE '%can_write_production_items(%'),
  20, 'twenty clauses (the insert and update rules of the five, tasks'' update, three link rules) call can_write_production_items'); -- 36
SELECT ok((SELECT with_check LIKE '%can_write_project(project_id) OR (can_write_production_items(project_id) AND (deleted_at IS NULL))%'
             FROM pg_policies WHERE schemaname = 'public' AND tablename = 'assets' AND policyname = 'assets_update'),
  'assets_update: only the central rule may put an asset in the Trash by an update'); -- 37
SELECT ok((SELECT with_check LIKE '%can_write_project(project_id) OR ((assignee_id = auth.uid()) AND (deleted_at IS NULL) AND can_write_production_items(project_id))%'
                  AND qual LIKE '%can_write_project(project_id) OR ((assignee_id = auth.uid()) AND can_write_production_items(project_id))%'
             FROM pg_policies WHERE schemaname = 'public' AND tablename = 'tasks' AND policyname = 'tasks_update'),
  'tasks_update: the new arm is the caller''s own task, kept theirs and out of the Trash'); -- 38

-- ── 39-43: can_write_production_items, as true before and after 0151 ──────────────────
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000101', '15600000-0000-4000-8000-0000000000a1', 'admin');
SELECT is(public.can_write_production_items('15600000-0000-4000-8000-000000000201'), true, 'an admin: yes'); -- 39
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000103', '15600000-0000-4000-8000-0000000000a1', 'user');
SELECT is(public.can_write_production_items('15600000-0000-4000-8000-000000000201'), true, 'a member seat: yes'); -- 40
SELECT pg_temp.as156('15600000-0000-4000-8000-00000000010a', '15600000-0000-4000-8000-0000000000a1', 'user');
SELECT is(public.can_write_production_items('15600000-0000-4000-8000-000000000201'), false,
  'a company user with no seat on a project with a team: false, never NULL'); -- 41
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000108', '15600000-0000-4000-8000-0000000000a1', 'user');
SELECT is(public.can_write_production_items('15600000-0000-4000-8000-000000000205'), false,
  'someone else''s personal space: false'); -- 42
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000109', '15600000-0000-4000-8000-0000000000b1', 'user');
SELECT is(public.can_write_production_items('15600000-0000-4000-8000-000000000201'), false,
  'a company user of another company with no seat: false'); -- 43

-- ── 44-49: what a reviewer is refused, before and after 0151 alike (by the result) ───────
SELECT pg_temp.as156('15600000-0000-4000-8000-000000000108', '15600000-0000-4000-8000-0000000000a1', 'user');
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  UPDATE public.assets SET deleted_at = now() WHERE id = '15600000-0000-4000-8000-000000000301';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
DO $$ BEGIN
  UPDATE public.tasks SET title = 'taken' WHERE id = '15600000-0000-4000-8000-000000000802';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
DO $$ BEGIN
  DELETE FROM public.scenes WHERE id = '15600000-0000-4000-8000-000000000401';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
DO $$ BEGIN
  UPDATE public.tasks SET assignee_id = NULL WHERE id = '15600000-0000-4000-8000-000000000803';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
DO $$ BEGIN
  UPDATE public.tasks SET deleted_at = now() WHERE id = '15600000-0000-4000-8000-000000000803';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
SELECT throws_ok($$INSERT INTO public.task_links (task_id, url) VALUES ('15600000-0000-4000-8000-000000000802', 'https://acme.example/r')$$,
  '42501'::char(5), NULL, 'a reviewer cannot add a link to a task that is not theirs'); -- 44
RESET ROLE;
SELECT is((SELECT deleted_at FROM public.assets WHERE id = '15600000-0000-4000-8000-000000000301'), NULL::timestamptz,
  'a reviewer cannot put an asset in the Trash by an update'); -- 45
SELECT is((SELECT title FROM public.tasks WHERE id = '15600000-0000-4000-8000-000000000802'), 'Nobody''s task',
  'a reviewer cannot change a task that is not theirs'); -- 46
SELECT ok(EXISTS (SELECT 1 FROM public.scenes WHERE id = '15600000-0000-4000-8000-000000000401'),
  'a reviewer cannot delete a scene'); -- 47
SELECT is((SELECT assignee_id FROM public.tasks WHERE id = '15600000-0000-4000-8000-000000000803'),
  '15600000-0000-4000-8000-000000000108'::uuid, 'a reviewer cannot hand their own task to nobody'); -- 48
SELECT is((SELECT deleted_at FROM public.tasks WHERE id = '15600000-0000-4000-8000-000000000803'), NULL::timestamptz,
  'a reviewer cannot put their own task in the Trash by an update'); -- 49

SELECT * FROM finish();
ROLLBACK;
