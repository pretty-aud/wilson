-- pgTAP 158: the no-team rule (migration 0151).
--
-- A project with no team (no row at all in project_members) may be changed
-- only by an admin or a company manager of its company. A company user opens
-- and reads it, and may still comment. A project WITH a team is unchanged for
-- a member seat (by hand a basic user's rights there do not tighten). Probes
-- run as the person, by direct query, undone at once (pg_temp.t158 answers
-- 'rows=N' or 'err=SQLSTATE'). Part C plants the no-team line back into each
-- function, shows a probe catches it, and restores the live body.
BEGIN;
SELECT plan(69);

-- ── fixture ───────────────────────────────────────────────────────────────────
INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
                        aud, role, instance_id, created_at, updated_at)
SELECT u.id, u.email, '', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('15800000-0000-4000-8000-000000000101'::uuid, 'a158-admin@test.local'),
    ('15800000-0000-4000-8000-000000000102'::uuid, 'a158-cmgr@test.local'),
    ('15800000-0000-4000-8000-000000000103'::uuid, 'a158-user@test.local'),
    ('15800000-0000-4000-8000-000000000104'::uuid, 'a158-noclaim@test.local'),
    ('15800000-0000-4000-8000-000000000105'::uuid, 'a158-memb@test.local'),
    ('15800000-0000-4000-8000-000000000106'::uuid, 'b158-admin@test.local')
  ) AS u(id, email)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspaces (id, name, slug) VALUES
  ('15800000-0000-4000-8000-0000000000a1', 'Acme 158', 'acme-158'),
  ('15800000-0000-4000-8000-0000000000b1', 'Zenith 158', 'zenith-158');
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active) VALUES
  ('15800000-0000-4000-8000-0000000000a1', '15800000-0000-4000-8000-000000000101', 'admin',   'a158_admin',   'Sam',  true),
  ('15800000-0000-4000-8000-0000000000a1', '15800000-0000-4000-8000-000000000102', 'manager', 'a158_cmgr',    'Lee',  true),
  ('15800000-0000-4000-8000-0000000000a1', '15800000-0000-4000-8000-000000000103', 'user',    'a158_user',    'Kim',  true),
  ('15800000-0000-4000-8000-0000000000a1', '15800000-0000-4000-8000-000000000104', 'user',    'a158_noclaim', 'Dana', true),
  ('15800000-0000-4000-8000-0000000000a1', '15800000-0000-4000-8000-000000000105', 'user',    'a158_memb',    'Ash',  true),
  ('15800000-0000-4000-8000-0000000000b1', '15800000-0000-4000-8000-000000000106', 'admin',   'b158_admin',   'Zed',  true);
INSERT INTO public.projects (id, workspace_id, title, created_by) VALUES
  ('15800000-0000-4000-8000-000000000201', '15800000-0000-4000-8000-0000000000a1', 'Acme (no team)',   '15800000-0000-4000-8000-000000000101'),
  ('15800000-0000-4000-8000-000000000202', '15800000-0000-4000-8000-0000000000a1', 'Acme (with team)', '15800000-0000-4000-8000-000000000101');
INSERT INTO public.project_members (project_id, user_id, project_role) VALUES
  ('15800000-0000-4000-8000-000000000202', '15800000-0000-4000-8000-000000000105', 'member');
INSERT INTO public.assets (id, project_id, workspace_id, name) VALUES
  ('15800000-0000-4000-8000-000000000301', '15800000-0000-4000-8000-000000000201', '15800000-0000-4000-8000-0000000000a1', 'No-team asset'),
  ('15800000-0000-4000-8000-000000000302', '15800000-0000-4000-8000-000000000202', '15800000-0000-4000-8000-0000000000a1', 'Team asset');
INSERT INTO public.tasks (id, project_id, workspace_id, title) VALUES
  ('15800000-0000-4000-8000-000000000801', '15800000-0000-4000-8000-000000000201', '15800000-0000-4000-8000-0000000000a1', 'No-team task');

CREATE FUNCTION pg_temp.t158(p_user uuid, p_ws uuid, p_role text, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE n bigint; v text;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', p_user, 'role', 'authenticated',
                        'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text, true);
    PERFORM set_config('role', 'authenticated', true);
    EXECUTE p_sql;
    GET DIAGNOSTICS n = ROW_COUNT;
    v := 'rows=' || n;
    RAISE EXCEPTION 'undo' USING ERRCODE = 'P0B58';
  EXCEPTION
    WHEN SQLSTATE 'P0B58' THEN NULL;
    WHEN OTHERS THEN v := 'err=' || SQLSTATE;
  END;
  RETURN v;
END $f$;

CREATE TEMP TABLE p158 (who text PRIMARY KEY, ord int, uid uuid, ws uuid, role text);
INSERT INTO p158 VALUES
  ('admin',   1, '15800000-0000-4000-8000-000000000101', '15800000-0000-4000-8000-0000000000a1', 'admin'),
  ('cmgr',    2, '15800000-0000-4000-8000-000000000102', '15800000-0000-4000-8000-0000000000a1', 'manager'),
  ('user',    3, '15800000-0000-4000-8000-000000000103', '15800000-0000-4000-8000-0000000000a1', 'user'),
  ('noclaim', 4, '15800000-0000-4000-8000-000000000104', '15800000-0000-4000-8000-0000000000a1', NULL),
  ('other',   5, '15800000-0000-4000-8000-000000000106', '15800000-0000-4000-8000-0000000000b1', 'admin');

CREATE TEMP TABLE o158 (ord int PRIMARY KEY, op text, sql text);
INSERT INTO o158 VALUES
  (1,  'ins_asset',     $s$INSERT INTO public.assets (project_id, workspace_id, name) VALUES ('15800000-0000-4000-8000-000000000201', '15800000-0000-4000-8000-0000000000a1', 'x')$s$),
  (2,  'upd_asset',     $s$UPDATE public.assets SET name = 'y' WHERE id = '15800000-0000-4000-8000-000000000301'$s$),
  (3,  'del_asset',     $s$DELETE FROM public.assets WHERE id = '15800000-0000-4000-8000-000000000301'$s$),
  (4,  'ins_task',      $s$INSERT INTO public.tasks (project_id, workspace_id, title) VALUES ('15800000-0000-4000-8000-000000000201', '15800000-0000-4000-8000-0000000000a1', 'x')$s$),
  (5,  'upd_task',      $s$UPDATE public.tasks SET title = 'y' WHERE id = '15800000-0000-4000-8000-000000000801'$s$),
  (6,  'ins_scene',     $s$INSERT INTO public.scenes (project_id, workspace_id, name) VALUES ('15800000-0000-4000-8000-000000000201', '15800000-0000-4000-8000-0000000000a1', 'x')$s$),
  (7,  'ins_phase',     $s$INSERT INTO public.phases (project_id, name) VALUES ('15800000-0000-4000-8000-000000000201', 'x')$s$),
  (8,  'ins_shot_list', $s$INSERT INTO public.shot_lists (project_id, workspace_id, title) VALUES ('15800000-0000-4000-8000-000000000201', '15800000-0000-4000-8000-0000000000a1', 'x')$s$),
  (9,  'upd_project',   $s$UPDATE public.projects SET title = 'y' WHERE id = '15800000-0000-4000-8000-000000000201'$s$),
  (10, 'trash_asset',   $s$SELECT public.soft_delete_row('assets', '15800000-0000-4000-8000-000000000301')$s$),
  (11, 'comment',       $s$INSERT INTO public.comments (workspace_id, entity_type, entity_id, body) VALUES ('15800000-0000-4000-8000-0000000000a1', 'project', '15800000-0000-4000-8000-000000000201', 'hi')$s$);

-- ── A (1-55): five people by eleven writes on the project with no team ──────────────
SELECT is(pg_temp.t158(p.uid, p.ws, p.role, o.sql),
          CASE
            WHEN p.who IN ('admin', 'cmgr') THEN 'rows=1'
            WHEN p.who IN ('user', 'noclaim') THEN CASE
              WHEN o.op = 'comment'     THEN 'rows=1'
              WHEN o.op = 'trash_asset' THEN 'err=P0001'
              WHEN o.op LIKE 'ins\_%'   THEN 'err=42501'
              ELSE 'rows=0' END
            ELSE CASE  -- another company's admin
              WHEN o.op = 'trash_asset' THEN 'err=P0001'
              WHEN o.op IN ('comment') OR o.op LIKE 'ins\_%' THEN 'err=42501'
              ELSE 'rows=0' END
          END,
          format('A: %s %s on the project with no team', p.who, o.op))
  FROM p158 p CROSS JOIN o158 o
 ORDER BY p.ord, o.ord;

-- ── B (56-63): reading it, the functions' answers, and a project with a team ───────────
SELECT set_config('request.jwt.claims', json_build_object('sub', '15800000-0000-4000-8000-000000000103', 'role', 'authenticated',
  'app_metadata', json_build_object('workspace_id', '15800000-0000-4000-8000-0000000000a1', 'app_role', 'user'))::text, true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM public.projects WHERE id = '15800000-0000-4000-8000-000000000201'), 1,
  'B: a company user opens the project with no team'); -- 56
SELECT is((SELECT count(*)::int FROM public.assets WHERE project_id = '15800000-0000-4000-8000-000000000201'), 1,
  'B: and reads its assets'); -- 57
RESET ROLE;
SELECT is(COALESCE(public.can_write_project('15800000-0000-4000-8000-000000000201'), false), false,
  'B: can_write_project, a company user, no team: false'); -- 58
SELECT is(COALESCE(public.can_edit_shot_lists('15800000-0000-4000-8000-000000000201'), false), false,
  'B: can_edit_shot_lists, a company user, no team: false'); -- 59
SELECT is(COALESCE(public.can_comment_project('15800000-0000-4000-8000-000000000201'), false), true,
  'B: can_comment_project, a company user, no team: still true'); -- 60
SELECT set_config('request.jwt.claims', json_build_object('sub', '15800000-0000-4000-8000-000000000102', 'role', 'authenticated',
  'app_metadata', json_build_object('workspace_id', '15800000-0000-4000-8000-0000000000a1', 'app_role', 'manager'))::text, true);
SELECT is(public.can_write_project('15800000-0000-4000-8000-000000000201'), true,
  'B: can_write_project, a company manager, no team: true'); -- 61
SELECT set_config('request.jwt.claims', '{}', true);
SELECT is(pg_temp.t158('15800000-0000-4000-8000-000000000105', '15800000-0000-4000-8000-0000000000a1', 'user',
          $s$UPDATE public.assets SET name = 'y' WHERE id = '15800000-0000-4000-8000-000000000302'$s$), 'rows=1',
  'B: on a project WITH a team, a member seat changes things as before'); -- 62
SELECT is(pg_temp.t158('15800000-0000-4000-8000-000000000103', '15800000-0000-4000-8000-0000000000a1', 'user',
          $s$UPDATE public.assets SET name = 'y' WHERE id = '15800000-0000-4000-8000-000000000302'$s$), 'rows=0',
  'B: on a project with a team, a company user with no seat still changes nothing'); -- 63

-- ── C (64-69): the no-team line planted back into each function, then the live body ─────
CREATE TEMP TABLE k158 (k text PRIMARY KEY, v text);
INSERT INTO k158 SELECT 'cwp',  pg_get_functiondef('public.can_write_project(uuid)'::regprocedure);
INSERT INTO k158 SELECT 'cesl', pg_get_functiondef('public.can_edit_shot_lists(uuid)'::regprocedure);
DO $$
DECLARE v text := (SELECT v FROM pg_temp.k158 WHERE k = 'cwp');
        f text := 'OR public.project_role_for(p_project) IN (''manager'', ''member'')';
BEGIN
  IF (length(v) - length(replace(v, f, ''))) / length(f) <> 1 THEN
    RAISE EXCEPTION 'C1: the seat line of can_write_project is not there exactly once';
  END IF;
  EXECUTE replace(v, f, 'OR NOT public.project_is_staffed(p_project) ' || f);
END $$;
SELECT is(pg_temp.t158('15800000-0000-4000-8000-000000000103', '15800000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o158 WHERE op = 'ins_asset')), 'rows=1',
  'CONTROL C1: with the no-team line back in can_write_project, a company user writes (probe A user ins_asset sees it)'); -- 64
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k158 WHERE k = 'cwp'); END $$;
SELECT is(pg_temp.t158('15800000-0000-4000-8000-000000000103', '15800000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o158 WHERE op = 'ins_asset')), 'err=42501', 'C1 restored'); -- 65
DO $$
DECLARE v text := (SELECT v FROM pg_temp.k158 WHERE k = 'cesl');
        f text := 'OR COALESCE(public.project_role_for(p_project) IN (''manager'', ''member'', ''reviewer''), FALSE)';
BEGIN
  IF (length(v) - length(replace(v, f, ''))) / length(f) <> 1 THEN
    RAISE EXCEPTION 'C2: the seat line of can_edit_shot_lists is not there exactly once';
  END IF;
  EXECUTE replace(v, f, 'OR NOT public.project_is_staffed(p_project) ' || f);
END $$;
SELECT is(pg_temp.t158('15800000-0000-4000-8000-000000000103', '15800000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o158 WHERE op = 'ins_shot_list')), 'rows=1',
  'CONTROL C2: with the no-team line back in can_edit_shot_lists, a company user makes a shot list (probe A user ins_shot_list sees it)'); -- 66
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k158 WHERE k = 'cesl'); END $$;
SELECT is(pg_temp.t158('15800000-0000-4000-8000-000000000103', '15800000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o158 WHERE op = 'ins_shot_list')), 'err=42501', 'C2 restored'); -- 67

-- C3: the reviewer arm widened by a no-team opening: a company user would create an asset there.
INSERT INTO k158 SELECT 'cwpi', pg_get_functiondef('public.can_write_production_items(uuid)'::regprocedure);
DO $$
DECLARE v text := (SELECT v FROM pg_temp.k158 WHERE k = 'cwpi');
        f text := 'OR COALESCE(public.project_role_for(p_project) = ''reviewer'', false)';
BEGIN
  IF (length(v) - length(replace(v, f, ''))) / length(f) <> 1 THEN
    RAISE EXCEPTION 'C3: the reviewer arm of can_write_production_items is not there exactly once';
  END IF;
  EXECUTE replace(v, f, f || ' OR NOT public.project_is_staffed(p_project)');
END $$;
SELECT is(pg_temp.t158('15800000-0000-4000-8000-000000000103', '15800000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o158 WHERE op = 'ins_asset')), 'rows=1',
  'CONTROL C3: with a no-team opening in the reviewer arm, a company user creates an asset (probe A user ins_asset sees it)'); -- 68
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k158 WHERE k = 'cwpi'); END $$;
SELECT is(pg_temp.t158('15800000-0000-4000-8000-000000000103', '15800000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o158 WHERE op = 'ins_asset')), 'err=42501', 'C3 restored'); -- 69

SELECT * FROM finish();
ROLLBACK;
