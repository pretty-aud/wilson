-- pgTAP 157: the reviewer rule (migrations 0150 and 0151).
--
-- A reviewer seat creates and changes a project's assets, scenes, shots,
-- levels and experiences, and works on their own task and its links; nothing
-- more. A company manager holding only a reviewer seat writes as a company
-- manager and still sees no money. Every probe runs as the person, by direct
-- query, in a savepoint that is undone at once (pg_temp.t157 answers
-- 'rows=N' or 'err=SQLSTATE').
--
-- Part C plants one breakage per condition, inside this transaction: it reads
-- the live rule, removes exactly one condition (refusing to run if the text
-- to remove is not there exactly once, so a breaker can never be a silent
-- no-op), shows the probe for that condition changes answer, and puts the
-- live rule back (shown by the same probe). Everything rolls back.
BEGIN;
SELECT plan(252);

-- ── fixture ───────────────────────────────────────────────────────────────────
INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
                        aud, role, instance_id, created_at, updated_at)
SELECT u.id, u.email, '', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('15700000-0000-4000-8000-000000000101'::uuid, 'a157-admin@test.local'),
    ('15700000-0000-4000-8000-000000000102'::uuid, 'a157-cmgr@test.local'),
    ('15700000-0000-4000-8000-000000000103'::uuid, 'a157-pmgr@test.local'),
    ('15700000-0000-4000-8000-000000000104'::uuid, 'a157-rev@test.local'),
    ('15700000-0000-4000-8000-000000000105'::uuid, 'a157-memb@test.local'),
    ('15700000-0000-4000-8000-000000000106'::uuid, 'a157-cmrev@test.local'),
    ('15700000-0000-4000-8000-000000000107'::uuid, 'a157-noseat@test.local'),
    ('15700000-0000-4000-8000-000000000108'::uuid, 'b157-other@test.local')
  ) AS u(id, email)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.workspaces (id, name, slug) VALUES
  ('15700000-0000-4000-8000-0000000000a1', 'Billboard 157', 'billboard-157'),
  ('15700000-0000-4000-8000-0000000000b1', 'Zenith 157', 'zenith-157');
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active) VALUES
  ('15700000-0000-4000-8000-0000000000a1', '15700000-0000-4000-8000-000000000101', 'admin',   'a157_admin',  'Sam',  true),
  ('15700000-0000-4000-8000-0000000000a1', '15700000-0000-4000-8000-000000000102', 'manager', 'a157_cmgr',   'Lee',  true),
  ('15700000-0000-4000-8000-0000000000a1', '15700000-0000-4000-8000-000000000103', 'user',    'a157_pmgr',   'Kim',  true),
  ('15700000-0000-4000-8000-0000000000a1', '15700000-0000-4000-8000-000000000104', 'user',    'a157_rev',    'Dana', true),
  ('15700000-0000-4000-8000-0000000000a1', '15700000-0000-4000-8000-000000000105', 'user',    'a157_memb',   'Ash',  true),
  ('15700000-0000-4000-8000-0000000000a1', '15700000-0000-4000-8000-000000000106', 'manager', 'a157_cmrev',  'Bo',   true),
  ('15700000-0000-4000-8000-0000000000a1', '15700000-0000-4000-8000-000000000107', 'user',    'a157_noseat', 'Cy',   true),
  ('15700000-0000-4000-8000-0000000000b1', '15700000-0000-4000-8000-000000000108', 'user',    'b157_other',  'Zed',  true);
INSERT INTO public.projects (id, workspace_id, title, created_by) VALUES
  ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'Billboard spot', '15700000-0000-4000-8000-000000000101'),
  ('15700000-0000-4000-8000-000000000202', '15700000-0000-4000-8000-0000000000b1', 'Zenith spot',    '15700000-0000-4000-8000-000000000108'),
  ('15700000-0000-4000-8000-000000000203', '15700000-0000-4000-8000-0000000000a1', 'Billboard reshoot', '15700000-0000-4000-8000-000000000101');
-- The reviewer's own personal space (as ensure_personal_space makes one): a project they write.
INSERT INTO public.projects (id, workspace_id, title, is_private, created_by, personal_owner_id) VALUES
  ('15700000-0000-4000-8000-000000000204', '15700000-0000-4000-8000-0000000000a1', 'Personal space', true,
   '15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-000000000104');
INSERT INTO public.project_members (project_id, user_id, project_role) VALUES
  ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-000000000103', 'manager'),
  ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-000000000104', 'reviewer'),
  ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-000000000105', 'member'),
  ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-000000000106', 'reviewer'),
  ('15700000-0000-4000-8000-000000000202', '15700000-0000-4000-8000-000000000108', 'member'),
  ('15700000-0000-4000-8000-000000000203', '15700000-0000-4000-8000-000000000104', 'reviewer'),
  ('15700000-0000-4000-8000-000000000204', '15700000-0000-4000-8000-000000000104', 'manager');
INSERT INTO public.assets (id, project_id, workspace_id, name, deleted_at) VALUES
  ('15700000-0000-4000-8000-000000000301', '15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'Hero car', NULL),
  ('15700000-0000-4000-8000-000000000302', '15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'Old car', now());
INSERT INTO public.scenes (id, project_id, workspace_id, name) VALUES
  ('15700000-0000-4000-8000-000000000401', '15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'Opening'),
  ('15700000-0000-4000-8000-000000000402', '15700000-0000-4000-8000-000000000204', '15700000-0000-4000-8000-0000000000a1', 'Her own scene');
INSERT INTO public.shots (id, project_id, workspace_id, name) VALUES
  ('15700000-0000-4000-8000-000000000501', '15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'Wide');
INSERT INTO public.levels (id, project_id, workspace_id, name) VALUES
  ('15700000-0000-4000-8000-000000000601', '15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'Dock');
INSERT INTO public.experiences (id, project_id, workspace_id, name) VALUES
  ('15700000-0000-4000-8000-000000000701', '15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'Lobby');
INSERT INTO public.tasks (id, project_id, workspace_id, title, assignee_id) VALUES
  ('15700000-0000-4000-8000-000000000801', '15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'Dana''s task', '15700000-0000-4000-8000-000000000104'),
  ('15700000-0000-4000-8000-000000000802', '15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'Ash''s task',  '15700000-0000-4000-8000-000000000105');
INSERT INTO public.tasks (id, project_id, workspace_id, title, assignee_id, deleted_at) VALUES
  ('15700000-0000-4000-8000-000000000804', '15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'Dana''s old task', '15700000-0000-4000-8000-000000000104', now()),
  ('15700000-0000-4000-8000-000000000805', '15700000-0000-4000-8000-000000000204', '15700000-0000-4000-8000-0000000000a1', 'Made in her space', '15700000-0000-4000-8000-000000000104', NULL);
-- The stored copy B6's file row names (a cloud file row must name one), so only the seat decides B6.
INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('rabbit-files', 'projects/15700000-0000-4000-8000-000000000201/project/15700000-0000-4000-8000-000000000201/1-review.txt', '15700000-0000-4000-8000-000000000105');
INSERT INTO public.task_links (id, task_id, label, url) VALUES
  ('15700000-0000-4000-8000-000000000901', '15700000-0000-4000-8000-000000000801', 'Brief', 'https://acme.example/brief'),
  ('15700000-0000-4000-8000-000000000902', '15700000-0000-4000-8000-000000000802', 'Ref',   'https://acme.example/ref');

-- One write as one person, undone at once: 'rows=N' or 'err=SQLSTATE'.
CREATE FUNCTION pg_temp.t157(p_user uuid, p_ws uuid, p_role text, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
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
    RAISE EXCEPTION 'undo' USING ERRCODE = 'P0B57';
  EXCEPTION
    WHEN SQLSTATE 'P0B57' THEN NULL;
    WHEN OTHERS THEN v := 'err=' || SQLSTATE;
  END;
  RETURN v;
END $f$;

-- Reads a policy clause as the catalog deparses it, replaces exactly one
-- occurrence of p_from by p_to and installs it; refuses if p_from is not there
-- exactly once (a breaker must not be a silent no-op). Returns the old text.
CREATE FUNCTION pg_temp.k157(p_tbl text, p_pol text, p_clause text, p_from text, p_to text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_old text; v_n int;
BEGIN
  SELECT CASE p_clause WHEN 'using' THEN pg_get_expr(pol.polqual, pol.polrelid) ELSE pg_get_expr(pol.polwithcheck, pol.polrelid) END
    INTO v_old FROM pg_policy pol WHERE pol.polrelid = ('public.' || p_tbl)::regclass AND pol.polname = p_pol;
  v_n := (length(v_old) - length(replace(v_old, p_from, ''))) / length(p_from);
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'k157: % % % holds "%" % times, not once', p_tbl, p_pol, p_clause, p_from, v_n;
  END IF;
  EXECUTE format('ALTER POLICY %I ON public.%I %s (%s)', p_pol, p_tbl,
                 CASE p_clause WHEN 'using' THEN 'USING' ELSE 'WITH CHECK' END, replace(v_old, p_from, p_to));
  RETURN v_old;
END $f$;
CREATE FUNCTION pg_temp.r157(p_tbl text, p_pol text, p_clause text, p_text text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE format('ALTER POLICY %I ON public.%I %s (%s)', p_pol, p_tbl,
                 CASE p_clause WHEN 'using' THEN 'USING' ELSE 'WITH CHECK' END, p_text);
END $f$;

CREATE TEMP TABLE p157 (who text PRIMARY KEY, uid uuid, ws uuid, role text);
INSERT INTO p157 VALUES
  ('admin',  '15700000-0000-4000-8000-000000000101', '15700000-0000-4000-8000-0000000000a1', 'admin'),
  ('cmgr',   '15700000-0000-4000-8000-000000000102', '15700000-0000-4000-8000-0000000000a1', 'manager'),
  ('pmgr',   '15700000-0000-4000-8000-000000000103', '15700000-0000-4000-8000-0000000000a1', 'user'),
  ('rev',    '15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user'),
  ('memb',   '15700000-0000-4000-8000-000000000105', '15700000-0000-4000-8000-0000000000a1', 'user'),
  ('cmrev',  '15700000-0000-4000-8000-000000000106', '15700000-0000-4000-8000-0000000000a1', 'manager'),
  ('noseat', '15700000-0000-4000-8000-000000000107', '15700000-0000-4000-8000-0000000000a1', 'user'),
  ('other',  '15700000-0000-4000-8000-000000000108', '15700000-0000-4000-8000-0000000000b1', 'user');

CREATE TEMP TABLE o157 (ord int PRIMARY KEY, op text, sql text);
INSERT INTO o157 VALUES
  (1,  'ins_asset',      $s$INSERT INTO public.assets (project_id, workspace_id, name) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'x')$s$),
  (2,  'upd_asset',      $s$UPDATE public.assets SET name = 'y' WHERE id = '15700000-0000-4000-8000-000000000301'$s$),
  (3,  'del_asset',      $s$DELETE FROM public.assets WHERE id = '15700000-0000-4000-8000-000000000301'$s$),
  (4,  'ins_scene',      $s$INSERT INTO public.scenes (project_id, workspace_id, name) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'x')$s$),
  (5,  'upd_scene',      $s$UPDATE public.scenes SET name = 'y' WHERE id = '15700000-0000-4000-8000-000000000401'$s$),
  (6,  'del_scene',      $s$DELETE FROM public.scenes WHERE id = '15700000-0000-4000-8000-000000000401'$s$),
  (7,  'ins_shot',       $s$INSERT INTO public.shots (project_id, workspace_id, name) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'x')$s$),
  (8,  'upd_shot',       $s$UPDATE public.shots SET name = 'y' WHERE id = '15700000-0000-4000-8000-000000000501'$s$),
  (9,  'del_shot',       $s$DELETE FROM public.shots WHERE id = '15700000-0000-4000-8000-000000000501'$s$),
  (10, 'ins_level',      $s$INSERT INTO public.levels (project_id, workspace_id, name) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'x')$s$),
  (11, 'upd_level',      $s$UPDATE public.levels SET name = 'y' WHERE id = '15700000-0000-4000-8000-000000000601'$s$),
  (12, 'del_level',      $s$DELETE FROM public.levels WHERE id = '15700000-0000-4000-8000-000000000601'$s$),
  (13, 'ins_exp',        $s$INSERT INTO public.experiences (project_id, workspace_id, name) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'x')$s$),
  (14, 'upd_exp',        $s$UPDATE public.experiences SET name = 'y' WHERE id = '15700000-0000-4000-8000-000000000701'$s$),
  (15, 'del_exp',        $s$DELETE FROM public.experiences WHERE id = '15700000-0000-4000-8000-000000000701'$s$),
  (16, 'ins_task',       $s$INSERT INTO public.tasks (project_id, workspace_id, title) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'x')$s$),
  (17, 'upd_task_rev',   $s$UPDATE public.tasks SET title = 'y' WHERE id = '15700000-0000-4000-8000-000000000801'$s$),
  (18, 'upd_task_memb',  $s$UPDATE public.tasks SET title = 'y' WHERE id = '15700000-0000-4000-8000-000000000802'$s$),
  (19, 'del_task_memb',  $s$DELETE FROM public.tasks WHERE id = '15700000-0000-4000-8000-000000000802'$s$),
  (20, 'ins_link_rev',   $s$INSERT INTO public.task_links (task_id, url) VALUES ('15700000-0000-4000-8000-000000000801', 'https://acme.example/n')$s$),
  (21, 'ins_link_memb',  $s$INSERT INTO public.task_links (task_id, url) VALUES ('15700000-0000-4000-8000-000000000802', 'https://acme.example/n')$s$),
  (22, 'del_link_rev',   $s$DELETE FROM public.task_links WHERE id = '15700000-0000-4000-8000-000000000901'$s$),
  (23, 'del_link_memb',  $s$DELETE FROM public.task_links WHERE id = '15700000-0000-4000-8000-000000000902'$s$);

-- ── A (1-184): eight people by twenty-three writes on a project with a team ───────
-- Writers (admin, company manager, the manager seat, a member seat, a company
-- manager with only a reviewer seat) may do all of it. The reviewer creates and
-- changes the five kinds and works on their own task and its links. A company
-- user with no seat, and a member of another company, may do none of it.
SELECT is(pg_temp.t157(p.uid, p.ws, p.role, o.sql),
          CASE
            WHEN p.who IN ('admin', 'cmgr', 'pmgr', 'memb', 'cmrev') THEN 'rows=1'
            WHEN p.who = 'rev' THEN CASE
              WHEN o.op IN ('ins_asset', 'upd_asset', 'ins_scene', 'upd_scene', 'ins_shot', 'upd_shot', 'ins_level', 'upd_level',
                            'ins_exp', 'upd_exp', 'upd_task_rev', 'ins_link_rev', 'del_link_rev') THEN 'rows=1'
              WHEN o.op IN ('ins_task', 'ins_link_memb') THEN 'err=42501'
              ELSE 'rows=0' END
            ELSE CASE WHEN o.op LIKE 'ins\_%' THEN 'err=42501' ELSE 'rows=0' END
          END,
          format('A: %s %s', p.who, o.op))
  FROM p157 p CROSS JOIN o157 o
 ORDER BY CASE p.who WHEN 'admin' THEN 1 WHEN 'cmgr' THEN 2 WHEN 'pmgr' THEN 3 WHEN 'rev' THEN 4 WHEN 'memb' THEN 5
                     WHEN 'cmrev' THEN 6 WHEN 'noseat' THEN 7 ELSE 8 END, o.ord;

-- ── B (185-217): what a reviewer is still refused, and what a reviewer keeps ─────────
CREATE TEMP TABLE b157 (ord int, label text, sql text, want text);
INSERT INTO b157 VALUES
  (1,  'B: the project row',                    $s$UPDATE public.projects SET title = 'y' WHERE id = '15700000-0000-4000-8000-000000000201'$s$, 'rows=0'),
  (2,  'B: the team',                            $s$INSERT INTO public.project_members (project_id, user_id, project_role) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-000000000107', 'member')$s$, 'err=42501'),
  (3,  'B: a phase',                             $s$INSERT INTO public.phases (project_id, name) VALUES ('15700000-0000-4000-8000-000000000201', 'x')$s$, 'err=42501'),
  (4,  'B: a milestone',                         $s$INSERT INTO public.milestones (project_id, workspace_id) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1')$s$, 'err=42501'),
  (5,  'B: a budget line',                       $s$INSERT INTO public.budget_lines (project_id, workspace_id) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1')$s$, 'err=42501'),
  (6,  'B: a file row (its key well formed and its stored copy there: only the seat refuses)', $s$INSERT INTO public.files (project_id, workspace_id, name, storage_provider, storage_path) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'review.txt', 'supabase', 'projects/15700000-0000-4000-8000-000000000201/project/15700000-0000-4000-8000-000000000201/1-review.txt')$s$, 'err=42501'),
  (7,  'B: a folder',                            $s$INSERT INTO public.folders (project_id, workspace_id, kind, slug, path) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'custom', 'x', 'x')$s$, 'err=42501'),
  (8,  'B: an attachment of their own task',     $s$INSERT INTO public.task_items (task_id, project_id, workspace_id, entity_type, entity_id) VALUES ('15700000-0000-4000-8000-000000000801', '15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'asset', '15700000-0000-4000-8000-000000000301')$s$, 'err=42501'),
  (9,  'B: a dependency of their own task',      $s$INSERT INTO public.task_dependencies (predecessor_id, successor_id) VALUES ('15700000-0000-4000-8000-000000000802', '15700000-0000-4000-8000-000000000801')$s$, 'err=42501'),
  (10, 'B: an asset in the Trash by an update',  $s$UPDATE public.assets SET deleted_at = now() WHERE id = '15700000-0000-4000-8000-000000000301'$s$, 'err=42501'),
  (11, 'B: an asset in the Trash by the Trash',  $s$SELECT public.soft_delete_row('assets', '15700000-0000-4000-8000-000000000301')$s$, 'err=P0001'),
  (12, 'B: their own task in the Trash',         $s$UPDATE public.tasks SET deleted_at = now() WHERE id = '15700000-0000-4000-8000-000000000801'$s$, 'err=42501'),
  (13, 'B: their own task handed to another',    $s$UPDATE public.tasks SET assignee_id = '15700000-0000-4000-8000-000000000105' WHERE id = '15700000-0000-4000-8000-000000000801'$s$, 'err=42501'),
  (14, 'B: their own task handed to nobody',     $s$UPDATE public.tasks SET assignee_id = NULL WHERE id = '15700000-0000-4000-8000-000000000801'$s$, 'err=42501'),
  (15, 'B: a link of another''s task changed',   $s$UPDATE public.task_links SET label = 'z' WHERE id = '15700000-0000-4000-8000-000000000902'$s$, 'rows=0'),
  (16, 'B: a link of their own task changed',    $s$UPDATE public.task_links SET label = 'z' WHERE id = '15700000-0000-4000-8000-000000000901'$s$, 'rows=1'),
  (17, 'B: an asset assigned to someone',        $s$UPDATE public.assets SET assignee_id = '15700000-0000-4000-8000-000000000105' WHERE id = '15700000-0000-4000-8000-000000000301'$s$, 'rows=1'),
  (18, 'B: a comment (as before)',               $s$INSERT INTO public.comments (workspace_id, entity_type, entity_id, body) VALUES ('15700000-0000-4000-8000-0000000000a1', 'task', '15700000-0000-4000-8000-000000000801', 'hi')$s$, 'rows=1'),
  (19, 'B: a shot list (as before)',             $s$INSERT INTO public.shot_lists (project_id, workspace_id, title) VALUES ('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-0000000000a1', 'x')$s$, 'rows=1'),
  (20, 'B: another''s task taken over',          $s$UPDATE public.tasks SET assignee_id = '15700000-0000-4000-8000-000000000104' WHERE id = '15700000-0000-4000-8000-000000000802'$s$, 'rows=0'),
  (21, 'B: an asset out of the Trash by an update', $s$UPDATE public.assets SET deleted_at = NULL WHERE id = '15700000-0000-4000-8000-000000000302'$s$, 'rows=0'),
  (22, 'B: an asset out of the Trash by the Trash', $s$SELECT public.restore_soft_deleted('assets', '15700000-0000-4000-8000-000000000302')$s$, 'err=P0001'),
  (23, 'B: their own task out of the Trash by an update', $s$UPDATE public.tasks SET deleted_at = NULL WHERE id = '15700000-0000-4000-8000-000000000804'$s$, 'rows=0'),
  (24, 'B: their own task out of the Trash by the Trash', $s$SELECT public.restore_soft_deleted('tasks', '15700000-0000-4000-8000-000000000804')$s$, 'err=P0001'),
  (25, 'B: their own task moved to another project they review', $s$UPDATE public.tasks SET project_id = '15700000-0000-4000-8000-000000000203' WHERE id = '15700000-0000-4000-8000-000000000801'$s$, 'err=42501'),
  (26, 'B: their own task attached to an asset by its older column', $s$UPDATE public.tasks SET asset_id = '15700000-0000-4000-8000-000000000301' WHERE id = '15700000-0000-4000-8000-000000000801'$s$, 'err=42501'),
  (27, 'B: their own task deleted for good',      $s$DELETE FROM public.tasks WHERE id = '15700000-0000-4000-8000-000000000801'$s$, 'rows=0'),
  (28, 'B: a scene moved out, into their own personal space (then theirs to delete)', $s$UPDATE public.scenes SET project_id = '15700000-0000-4000-8000-000000000204' WHERE id = '15700000-0000-4000-8000-000000000401'$s$, 'err=42501'),
  (29, 'B: an asset moved out, into their own personal space', $s$UPDATE public.assets SET project_id = '15700000-0000-4000-8000-000000000204' WHERE id = '15700000-0000-4000-8000-000000000301'$s$, 'err=42501'),
  (30, 'B: a task made in their own space, moved in (a task created by the back door)', $s$UPDATE public.tasks SET project_id = '15700000-0000-4000-8000-000000000201' WHERE id = '15700000-0000-4000-8000-000000000805'$s$, 'err=42501'),
  (31, 'B: assets out of the Trash by an UPDATE that names no row', $s$UPDATE public.assets SET deleted_at = NULL$s$, 'err=42501'),
  (32, 'B: their tasks out of the Trash by an UPDATE that names no row', $s$UPDATE public.tasks SET deleted_at = NULL$s$, 'err=42501'),
  (33, 'B: a shot moved under a scene of their own space (to be deleted there with it)', $s$UPDATE public.shots SET scene_id = '15700000-0000-4000-8000-000000000402' WHERE id = '15700000-0000-4000-8000-000000000501'$s$, 'err=23503');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user', b.sql), b.want, b.label)
  FROM b157 b ORDER BY b.ord;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000105', '15700000-0000-4000-8000-0000000000a1', 'user', (SELECT sql FROM b157 WHERE ord = 6)), 'rows=1',
  'CONTROL B6: the same file row lands for a member: the seat, nothing else, refuses the reviewer'); -- 218

-- ── 219-220: money stays the manager seat's and the admins' ───────────────────────────
SELECT set_config('request.jwt.claims', json_build_object('sub', '15700000-0000-4000-8000-000000000106', 'role', 'authenticated',
  'app_metadata', json_build_object('workspace_id', '15700000-0000-4000-8000-0000000000a1', 'app_role', 'manager'))::text, true);
SELECT is(COALESCE(public.can_access_project_money('15700000-0000-4000-8000-000000000201'), false), false,
  'a company manager with only a reviewer seat sees no money'); -- 219
SELECT set_config('request.jwt.claims', json_build_object('sub', '15700000-0000-4000-8000-000000000104', 'role', 'authenticated',
  'app_metadata', json_build_object('workspace_id', '15700000-0000-4000-8000-0000000000a1', 'app_role', 'user'))::text, true);
SELECT is(COALESCE(public.can_access_project_money('15700000-0000-4000-8000-000000000201'), false), false,
  'a reviewer sees no money'); -- 220
SELECT set_config('request.jwt.claims', '{}', true);

-- ── C (221-252): one planted breakage per condition, then the live rule back ───────────
-- C1: without the reviewer arm, the reviewer can no longer create an asset.
CREATE TEMP TABLE k157 (k text PRIMARY KEY, v text);
-- fn_move_and_trash_guard's live body, and a breaker that installs it with one piece replaced
-- (refusing to run if that piece is not there exactly once). Restored by EXECUTE of the saved body.
INSERT INTO k157 SELECT 'move', pg_get_functiondef('public.fn_move_and_trash_guard()'::regprocedure);
CREATE FUNCTION pg_temp.b157(p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v text := (SELECT v FROM pg_temp.k157 WHERE k = 'move');
BEGIN
  IF (length(v) - length(replace(v, p_from, ''))) / length(p_from) <> 1 THEN
    RAISE EXCEPTION 'b157: "%" is not in fn_move_and_trash_guard exactly once', p_from;
  END IF;
  EXECUTE replace(v, p_from, p_to);
END $f$;
INSERT INTO k157 SELECT 'cwpi', pg_get_functiondef('public.can_write_production_items(uuid)'::regprocedure);
CREATE OR REPLACE FUNCTION public.can_write_production_items(p_project uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(public.can_write_project(p_project), false);
$$;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o157 WHERE op = 'ins_asset')), 'err=42501',
  'CONTROL C1: with the reviewer arm removed, the reviewer''s create is refused (probe A rev ins_asset sees the arm)'); -- 221
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k157 WHERE k = 'cwpi'); END $$;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o157 WHERE op = 'ins_asset')), 'rows=1', 'C1 restored: the reviewer creates again'); -- 222

-- C2: tasks_update USING without "it is their own task": the reviewer would take another's task over
-- (assign it to themselves). Only USING refuses that: the new row would pass CHECK.
INSERT INTO k157 SELECT 'c2', pg_temp.k157('tasks', 'tasks_update', 'using',
  '((assignee_id = auth.uid()) AND can_write_production_items(project_id))', 'can_write_production_items(project_id)');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 20)), 'rows=1',
  'CONTROL C2: without the own-task condition in USING, the reviewer takes another''s task over (probe B20 sees it)'); -- 223
SELECT pg_temp.r157('tasks', 'tasks_update', 'using', (SELECT v FROM k157 WHERE k = 'c2'));
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 20)), 'rows=0', 'C2 restored'); -- 224

-- C3: assets_update CHECK's own "deleted_at IS NULL". assets_select (0014) already refuses any plain
-- UPDATE that puts an asset in the Trash (the new row would be unreadable), so it is widened first, here,
-- to show the reviewer arm's condition holds on its own; then the condition is removed; then both return.
CREATE POLICY t157_wide_select ON public.assets FOR SELECT USING (true);
-- 0151's Trash guard stands down too, so the arm's condition is the only lock left.
SELECT pg_temp.b157('AND NOT COALESCE(public.can_write_project(OLD.project_id), false) THEN', 'AND false THEN');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 10)), 'err=42501',
  'C3: with assets_select widened, the reviewer arm''s own deleted_at IS NULL still refuses the Trash by an update'); -- 225
INSERT INTO k157 SELECT 'c3', pg_temp.k157('assets', 'assets_update', 'check',
  '(can_write_production_items(project_id) AND (deleted_at IS NULL))', 'can_write_production_items(project_id)');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 10)), 'rows=1',
  'CONTROL C3: without deleted_at IS NULL (assets_select widened), the reviewer trashes an asset by an update (probe B10 sees it)'); -- 226
SELECT pg_temp.r157('assets', 'assets_update', 'check', (SELECT v FROM k157 WHERE k = 'c3'));
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 10)), 'err=42501', 'C3 restored: the arm''s own condition refuses again (the Trash guard still stood down)'); -- 227
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k157 WHERE k = 'move'); END $$;
DROP POLICY t157_wide_select ON public.assets;

-- C4: task_links_insert without "the task is their own": the reviewer would add a link to another's task.
INSERT INTO k157 SELECT 'c4', pg_temp.k157('task_links', 'task_links_insert', 'check',
  '((t.assignee_id = auth.uid()) AND can_write_production_items(t.project_id))', 'can_write_production_items(t.project_id)');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o157 WHERE op = 'ins_link_memb')), 'rows=1',
  'CONTROL C4: without the own-task condition, the reviewer links another''s task (probe A rev ins_link_memb sees it)'); -- 228
SELECT pg_temp.r157('task_links', 'task_links_insert', 'check', (SELECT v FROM k157 WHERE k = 'c4'));
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o157 WHERE op = 'ins_link_memb')), 'err=42501', 'C4 restored'); -- 229

-- C5: tasks_update CHECK without "still their own": the reviewer would hand the task away.
INSERT INTO k157 SELECT 'c5', pg_temp.k157('tasks', 'tasks_update', 'check',
  '((assignee_id = auth.uid()) AND (deleted_at IS NULL) AND can_write_production_items(project_id))',
  '((deleted_at IS NULL) AND can_write_production_items(project_id))');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 13)), 'rows=1',
  'CONTROL C5: without the own-task condition in CHECK, the reviewer hands the task to another (probe B13 sees it)'); -- 230
SELECT pg_temp.r157('tasks', 'tasks_update', 'check', (SELECT v FROM k157 WHERE k = 'c5'));
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 13)), 'err=42501', 'C5 restored'); -- 231

-- C6: tasks_update CHECK's own "deleted_at IS NULL" on the own-task arm, isolated the same way: tasks_select
-- (0014) is widened first, so only the arm's condition stands between the reviewer and the Trash.
CREATE POLICY t157_wide_select ON public.tasks FOR SELECT USING (true);
-- 0151's Trash guard stands down too, so the arm's condition is the only lock left.
SELECT pg_temp.b157('AND NOT COALESCE(public.can_write_project(OLD.project_id), false) THEN', 'AND false THEN');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 12)), 'err=42501',
  'C6: with tasks_select widened, the own-task arm''s deleted_at IS NULL still refuses the Trash by an update'); -- 232
INSERT INTO k157 SELECT 'c6', pg_temp.k157('tasks', 'tasks_update', 'check',
  '((assignee_id = auth.uid()) AND (deleted_at IS NULL) AND can_write_production_items(project_id))',
  '((assignee_id = auth.uid()) AND can_write_production_items(project_id))');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 12)), 'rows=1',
  'CONTROL C6: without deleted_at IS NULL (tasks_select widened), the reviewer trashes their own task (probe B12 sees it)'); -- 233
SELECT pg_temp.r157('tasks', 'tasks_update', 'check', (SELECT v FROM k157 WHERE k = 'c6'));
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 12)), 'err=42501', 'C6 restored: the arm''s own condition refuses again (the Trash guard still stood down)'); -- 234
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k157 WHERE k = 'move'); END $$;
DROP POLICY t157_wide_select ON public.tasks;

-- C7: the forbidden shortcut, the central rule saying yes to reviewers: the reviewer would change the project row.
INSERT INTO k157 SELECT 'cwp', pg_get_functiondef('public.can_write_project(uuid)'::regprocedure);
DO $$
DECLARE v text := (SELECT v FROM pg_temp.k157 WHERE k = 'cwp');
BEGIN
  IF (length(v) - length(replace(v, 'IN (''manager'', ''member'')', ''))) / length('IN (''manager'', ''member'')') <> 1 THEN
    RAISE EXCEPTION 'C7: the seat list of can_write_project is not there exactly once';
  END IF;
  EXECUTE replace(v, 'IN (''manager'', ''member'')', 'IN (''manager'', ''member'', ''reviewer'')');
END $$;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 1)), 'rows=1',
  'CONTROL C7: if the central rule said yes to reviewers, the reviewer would change the project row (probe B1 sees it)'); -- 235
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k157 WHERE k = 'cwp'); END $$;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 1)), 'rows=0', 'C7 restored'); -- 236

-- C8: task_links_delete without "the task is their own": the reviewer would remove another's link.
INSERT INTO k157 SELECT 'c8', pg_temp.k157('task_links', 'task_links_delete', 'using',
  '((t.assignee_id = auth.uid()) AND can_write_production_items(t.project_id))', 'can_write_production_items(t.project_id)');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o157 WHERE op = 'del_link_memb')), 'rows=1',
  'CONTROL C8: without the own-task condition, the reviewer removes another''s link (probe A rev del_link_memb sees it)'); -- 237
SELECT pg_temp.r157('task_links', 'task_links_delete', 'using', (SELECT v FROM k157 WHERE k = 'c8'));
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o157 WHERE op = 'del_link_memb')), 'rows=0', 'C8 restored'); -- 238

-- C9: task_links_update without "the task is their own": the reviewer would change another's link.
INSERT INTO k157 SELECT 'c9', pg_temp.k157('task_links', 'task_links_update', 'using',
  '((t.assignee_id = auth.uid()) AND can_write_production_items(t.project_id))', 'can_write_production_items(t.project_id)');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 15)), 'rows=1',
  'CONTROL C9: without the own-task condition, the reviewer changes another''s link (probe B15 sees it)'); -- 239
SELECT pg_temp.r157('task_links', 'task_links_update', 'using', (SELECT v FROM k157 WHERE k = 'c9'));
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 15)), 'rows=0', 'C9 restored'); -- 240

-- C10: the reviewer arm widened by a word or two ("= 'reviewer'" to "IS DISTINCT FROM 'nobody'", a test every
-- caller passes): a company user with no seat would create an asset (probe A noseat ins_asset sees it).
INSERT INTO k157 SELECT 'cwpi10', pg_get_functiondef('public.can_write_production_items(uuid)'::regprocedure);
DO $$
DECLARE v text := (SELECT v FROM pg_temp.k157 WHERE k = 'cwpi10');
        f text := 'public.project_role_for(p_project) = ''reviewer''';
BEGIN
  IF (length(v) - length(replace(v, f, ''))) / length(f) <> 1 THEN
    RAISE EXCEPTION 'C10: the reviewer test of can_write_production_items is not there exactly once';
  END IF;
  EXECUTE replace(v, f, 'public.project_role_for(p_project) IS DISTINCT FROM ''nobody''');
END $$;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000107', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o157 WHERE op = 'ins_asset')), 'rows=1',
  'CONTROL C10: with the reviewer arm widened to every seat or none, a company user with no seat creates an asset (probe A noseat ins_asset sees it)'); -- 241
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k157 WHERE k = 'cwpi10'); END $$;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000107', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM o157 WHERE op = 'ins_asset')), 'err=42501', 'C10 restored'); -- 242

-- C11 to C14: fn_move_and_trash_guard (0151), one condition removed at a time. B25 (a move between
-- two projects the reviewer only reviews) is refused by both sides, so each side has its own probe.
-- C11: the NEW side ("both projects"): without it, a task made elsewhere moves in.
SELECT pg_temp.b157('AND COALESCE(public.can_write_project(NEW.project_id), false)', 'AND true');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 30)), 'rows=1',
  'CONTROL C11: without the new project''s check, the reviewer moves a task made in their space into the project (probe B30 sees it)'); -- 243
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k157 WHERE k = 'move'); END $$;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 30)), 'err=42501', 'C11 restored'); -- 244
-- C12: the OLD side: without it, a scene moves out to the reviewer's own space (to be deleted there).
SELECT pg_temp.b157('NOT (COALESCE(public.can_write_project(OLD.project_id), false)', 'NOT (true');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 28)), 'rows=1',
  'CONTROL C12: without the old project''s check, the reviewer moves a scene out to their own space (probe B28 sees it)'); -- 245
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k157 WHERE k = 'move'); END $$;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 28)), 'err=42501', 'C12 restored'); -- 246
-- C13: the Trash: without it, an UPDATE that names no row brings the project's assets back.
SELECT pg_temp.b157('AND NOT COALESCE(public.can_write_project(OLD.project_id), false) THEN', 'AND false THEN');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 31)), 'rows=2',
  'CONTROL C13: without the Trash check, the reviewer brings an asset back by an UPDATE that names no row (probe B31 sees it)'); -- 247
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k157 WHERE k = 'move'); END $$;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 31)), 'err=42501', 'C13 restored'); -- 248

-- C14: the Trash check's TASKS half: without 'tasks' in its list, the reviewer's own task comes back
-- by an UPDATE that names no row (probe B32; the three rows the reviewer's rule admits).
SELECT pg_temp.b157('IN (''assets'', ''tasks'')', 'IN (''assets'')');
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 32)), 'rows=3',
  'CONTROL C14: without tasks in the Trash check, the reviewer brings their task back by an UPDATE that names no row (probe B32 sees it)'); -- 249
DO $$ BEGIN EXECUTE (SELECT v FROM pg_temp.k157 WHERE k = 'move'); END $$;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 32)), 'err=42501', 'C14 restored'); -- 250

-- C15: B33 is refused by the same-project guard on shots (0107; 0114's body): with it off, the reviewer
-- points a shot at a scene of their own space (which they could then delete, and the shot with it).
ALTER TABLE public.shots DISABLE TRIGGER trg_shots_same_project_refs;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 33)), 'rows=1',
  'CONTROL C15: without the same-project guard, the reviewer re-points a shot to a scene of their own space (probe B33 sees it)'); -- 251
ALTER TABLE public.shots ENABLE TRIGGER trg_shots_same_project_refs;
SELECT is(pg_temp.t157('15700000-0000-4000-8000-000000000104', '15700000-0000-4000-8000-0000000000a1', 'user',
          (SELECT sql FROM b157 WHERE ord = 33)), 'err=23503', 'C15 restored'); -- 252

SELECT * FROM finish();
ROLLBACK;
