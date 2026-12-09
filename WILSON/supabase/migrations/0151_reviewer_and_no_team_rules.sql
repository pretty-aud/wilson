-- =============================================================================
-- 0151_reviewer_and_no_team_rules.sql: the reviewer rule and the no-team rule
-- (the owner's rulings of 2026-12-09, build 6 of the assistant, clients and
-- Pipeline track). Function bodies, and one guard trigger on each of six
-- tables (§3b); no column, rule or constraint is altered. Applying it takes a
-- SHARE ROW EXCLUSIVE lock on assets, scenes, shots, levels, experiences and
-- tasks for a moment (writes wait, reads do not); its pre-flight takes all six
-- in one statement. APPLY IT THROUGH THE HOUSE APPLY WRAPPER, which runs
-- `LOCK TABLE public.assets, public.scenes, public.shots, public.levels,
-- public.experiences, public.tasks IN SHARE ROW EXCLUSIVE MODE NOWAIT` first in
-- the same transaction and tries again ten seconds later if one is busy.
--
-- WHAT CHANGES FOR PEOPLE
-- -----------------------
--   A reviewer seat on a project may create and change its assets, scenes,
--   shots, levels and experiences, and work on their own tasks (a task whose
--   assignee they are) and those tasks' links. They still may not delete or
--   put in the Trash any of them, create a task, hand their task to someone
--   else, touch another person's task or links, or change the project row,
--   its team, phases, milestones, budget, files or folders: those rules call
--   can_write_project, which does not say yes to reviewers.
--   A project with no team (no row at all in project_members) may be changed
--   only by an admin or a company manager of its company. A company user
--   opens and reads it, and may still comment (can_comment_project keeps its
--   no-team line: a comment is discussion, and it is how a user asks for a
--   team). Shot lists, edits, bins and takes close with the project
--   (can_edit_shot_lists loses its no-team line too).
--   A company manager who holds only a reviewer seat changes everything as a
--   company manager, as before (the first line of can_write_project).
--   A reviewer who edits an item's description or notes also adds and removes
--   that item's INLINE M.O.T.H. links: the links follow the words, as for a
--   member (fn_moth_text_mentions, 0127, is a definer that does not ask
--   moth_can_write_target). Hand-drawn M.O.T.H. links and tags stay the
--   central rule's.
--
-- WHAT THIS FILE DOES
-- -------------------
--   §1  can_write_project: 0110's body with exactly one line removed,
--       "OR NOT public.project_is_staffed(p_project)". Every other line is
--       0110's, word for word. It reaches every rule and function that calls
--       it (70 rules on 21 tables at 0150, fn_trash_authz,
--       can_presign_project_write, the office-server and Moth writers).
--   §2  can_edit_shot_lists: 0110's body with its no-team line removed, the
--       same way.
--   §3  can_write_production_items: 0150's body (exactly can_write_project)
--       plus "OR the caller holds a reviewer seat on the project"; a personal
--       space answers as can_write_project does. It is called by the insert
--       and update rules of assets, scenes, shots, levels and experiences, by
--       tasks_update (the caller's own task only) and by the three write
--       rules of task_links (the caller's own task only), all restated by 0150.
--   §3b fn_move_and_trash_guard, BEFORE UPDATE OF project_id (and, where the
--       table has a Trash, deleted_at) ON assets, scenes, shots, levels,
--       experiences and tasks, for a client caller: a row moves to another
--       project only if can_write_project admits the caller on BOTH projects,
--       and goes into or out of the Trash only if it admits them on the row's
--       project. The rules of 0150 judge a reviewer's UPDATE by the row's
--       project in USING and the NEW row's project in CHECK, so without this a
--       reviewer could move an item into a project they write (their own
--       personal space) and delete it there, its cascade taking the shots of a
--       scene with it; create a task there and move it in; or bring a row back
--       from the Trash with an UPDATE that names no row (no SELECT rule judges
--       a statement that reads no column). Inert for everyone the central rule
--       admits, which is how members, managers and admins move and bin today.
--   §3c fn_assignee_active_guard (0150) restated: the membership row is read
--       FOR SHARE, so an assignment cannot race a deactivation past the
--       clearing trigger. Every other line is 0150's.
--   §4  COMMENTs; §5 post-conditions.
--
-- The pre-flight pins each body it replaces (0110's two, 0150's two) or this
-- file's own, and the twenty clauses 0150 restated (the reviewer arm turns on
-- here, so the conditions that hold it in, own task, not in the Trash, must be
-- exactly 0150's), so a re-run is safe and a change someone else made stops
-- it. A replay of 0013, 0084 or 0110 would put the no-team line back: those
-- files refuse to run once later files have restated what they pin, and this
-- file refuses a body it does not know. A replay of 0150 is refused by 0150's
-- own pre-flight once this file is in. Suites 157 (the reviewer rule) and 158
-- (the no-team rule); 156 holds before and after this file.
-- =============================================================================

SET LOCAL lock_timeout = '2s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  v_md5   TEXT;
  v_n     INT;
  v_bad   TEXT := '';
  v_saved TEXT := current_setting('search_path');
  r       RECORD;
BEGIN
  IF to_regprocedure('public.can_write_production_items(uuid)') IS NULL THEN
    RAISE EXCEPTION '0151 refused: 0150 must be applied first (can_write_production_items is missing)';
  END IF;
  -- Every lock §3b's triggers need, in one statement, before anything changes
  -- (inside the block, so a runner that applies statement by statement still
  -- takes them together).
  LOCK TABLE public.assets, public.scenes, public.shots, public.levels, public.experiences, public.tasks
    IN SHARE ROW EXCLUSIVE MODE;
  SELECT count(*) INTO v_n FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename IN ('assets', 'scenes', 'shots', 'levels', 'experiences', 'tasks', 'task_links')
     AND (COALESCE(qual, '') LIKE '%can_write_production_items(%' OR COALESCE(with_check, '') LIKE '%can_write_production_items(%');
  IF v_n <> 14 THEN
    RAISE EXCEPTION '0151 refused: % of the 14 rules 0150 restated call can_write_production_items; this file gives that function its reviewer arm, so every one must', v_n;
  END IF;

  SELECT md5(replace(prosrc, chr(13), '')) INTO v_md5 FROM pg_proc WHERE oid = 'public.can_write_project(uuid)'::regprocedure;
  IF v_md5 IS DISTINCT FROM '27d63e6982ef5aac91af41cc61b80cff'      -- 0110's body
     AND v_md5 IS DISTINCT FROM 'c8a421e25ebe7b9b4240bb807746cad0' THEN -- this file's §1
    RAISE EXCEPTION '0151 pre-flight failed: can_write_project is neither 0110''s body nor this file''s (md5 %): a later file restated it, and restating it here would take that change back', v_md5;
  END IF;
  SELECT md5(replace(prosrc, chr(13), '')) INTO v_md5 FROM pg_proc WHERE oid = 'public.can_edit_shot_lists(uuid)'::regprocedure;
  IF v_md5 IS DISTINCT FROM '2a8859eb6d84ecd7d94044cca411faa0'      -- 0110's body
     AND v_md5 IS DISTINCT FROM '1e7b080d431cc0f34998f6aaab44c02f' THEN -- this file's §2
    RAISE EXCEPTION '0151 pre-flight failed: can_edit_shot_lists is neither 0110''s body nor this file''s (md5 %)', v_md5;
  END IF;
  SELECT md5(replace(prosrc, chr(13), '')) INTO v_md5 FROM pg_proc WHERE oid = 'public.fn_assignee_active_guard()'::regprocedure;
  IF v_md5 IS DISTINCT FROM '5034a9ed58b8e9032319578e4a0a1258'      -- 0150's body
     AND v_md5 IS DISTINCT FROM '12549e83916ed18cd7cb53f1ad7547c2' THEN -- this file's §3c
    RAISE EXCEPTION '0151 pre-flight failed: fn_assignee_active_guard is neither 0150''s body nor this file''s (md5 %)', v_md5;
  END IF;
  -- The twenty clauses 0150 restated, exactly as its post-condition left them.
  PERFORM set_config('search_path', '', true);
  FOR r IN
    SELECT x.tbl, x.pol, x.clause, x.want
      FROM (VALUES
        ('assets', 'assets_insert', 'check', 'b51e718bc731978d0cb6f5ccfb914438'),
        ('assets', 'assets_update', 'using', 'b51e718bc731978d0cb6f5ccfb914438'),
        ('assets', 'assets_update', 'check', '2ee0293d0eb606c4f55b4d84e1be3581'),
        ('scenes', 'scenes_insert', 'check', 'e755c531260b9f974642ec939aae401f'),
        ('scenes', 'scenes_update', 'using', 'e755c531260b9f974642ec939aae401f'),
        ('scenes', 'scenes_update', 'check', 'ef11757d7d0063bce80d0719adafb79c'),
        ('shots', 'shots_insert', 'check', 'd299ac8aabcdf7da74b2d070a7d29923'),
        ('shots', 'shots_update', 'using', 'd299ac8aabcdf7da74b2d070a7d29923'),
        ('shots', 'shots_update', 'check', 'cae80ccebe3bd6a6da0c8c4a3e973bd5'),
        ('levels', 'levels_insert', 'check', '654de514e93ad886b44b1c931d26ef29'),
        ('levels', 'levels_update', 'using', '654de514e93ad886b44b1c931d26ef29'),
        ('levels', 'levels_update', 'check', '4fffd6b9dfd81d7cb3154beeae8f291c'),
        ('experiences', 'experiences_insert', 'check', '4c3fb04b36e9755952f7959fc7697b5c'),
        ('experiences', 'experiences_update', 'using', '4c3fb04b36e9755952f7959fc7697b5c'),
        ('experiences', 'experiences_update', 'check', '3c07fdb523ad822ec68886685a9f4b09'),
        ('tasks', 'tasks_update', 'using', '44791f78203430dcd4632544a5d3139d'),
        ('tasks', 'tasks_update', 'check', 'bd98aebdbadbfe8d28ade3c2b04a50dd'),
        ('task_links', 'task_links_insert', 'check', 'f92d493071c53a7295c33ddc804b0408'),
        ('task_links', 'task_links_update', 'using', 'f92d493071c53a7295c33ddc804b0408'),
        ('task_links', 'task_links_delete', 'using', 'f92d493071c53a7295c33ddc804b0408')
      ) AS x(tbl, pol, clause, want)
  LOOP
    IF (SELECT md5(COALESCE(pg_catalog.pg_get_expr(CASE r.clause WHEN 'using' THEN pol.polqual ELSE pol.polwithcheck END,
                                                   pol.polrelid), ''))
          FROM pg_catalog.pg_policy pol
         WHERE pol.polrelid = pg_catalog.to_regclass('public.' || r.tbl) AND pol.polname = r.pol) IS DISTINCT FROM r.want THEN
      v_bad := v_bad || format(' %s.%s %s;', r.tbl, r.pol, r.clause);
    END IF;
  END LOOP;
  PERFORM set_config('search_path', v_saved, true);
  IF v_bad <> '' THEN
    RAISE EXCEPTION '0151 pre-flight failed: these clauses are not the text 0150 left, so turning the reviewer arm on could open more than 0150 decided:%', v_bad;
  END IF;
  SELECT md5(replace(prosrc, chr(13), '')) INTO v_md5 FROM pg_proc WHERE oid = 'public.can_write_production_items(uuid)'::regprocedure;
  IF v_md5 IS DISTINCT FROM '91499eba644de6058447af1f16a366d2'      -- 0150's body
     AND v_md5 IS DISTINCT FROM '50fbb1cb748532f85d8d5dfda376324f' THEN -- this file's §3
    RAISE EXCEPTION '0151 pre-flight failed: can_write_production_items is neither 0150''s body nor this file''s (md5 %)', v_md5;
  END IF;
END $$;

-- §1 The central rule: no write on a project with no team, but for an admin or a company manager ----
CREATE OR REPLACE FUNCTION public.can_write_project(p_project uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
           WHEN (SELECT p.personal_owner_id FROM public.projects p WHERE p.id = p_project) IS NOT NULL
             THEN COALESCE((SELECT p.personal_owner_id = auth.uid() FROM public.projects p WHERE p.id = p_project), false)
           ELSE public.current_app_role() IN ('admin', 'manager')
             OR public.project_role_for(p_project) IN ('manager', 'member')
         END;
$$;

-- §2 Shot lists, edits, bins and takes close with the project ------------------------------
CREATE OR REPLACE FUNCTION public.can_edit_shot_lists(p_project uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
           WHEN (SELECT p.personal_owner_id FROM public.projects p WHERE p.id = p_project) IS NOT NULL
             THEN COALESCE((SELECT p.personal_owner_id = auth.uid() FROM public.projects p WHERE p.id = p_project), false)
           ELSE COALESCE(public.current_app_role() IN ('admin', 'manager'), FALSE)
             OR COALESCE(public.project_role_for(p_project) IN ('manager', 'member', 'reviewer'), FALSE)
         END;
$$;

-- §3 The reviewer arm ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_write_production_items(p_project uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
           WHEN (SELECT p.personal_owner_id FROM public.projects p WHERE p.id = p_project) IS NOT NULL
             THEN COALESCE(public.can_write_project(p_project), false)
           ELSE COALESCE(public.can_write_project(p_project), false)
             OR COALESCE(public.project_role_for(p_project) = 'reviewer', false)
         END;
$$;

-- §3b Moving a thing to another project, and the Trash, stay the central rule's -----------------
CREATE OR REPLACE FUNCTION public.fn_move_and_trash_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- A client caller only (PostgREST's role, unchanged inside a client-called
  -- definer such as soft_delete_row, whose own gate asks the same rule); the
  -- migration runner and the service role are not bound. BEFORE ROW: it
  -- judges only rows the caller's UPDATE rule let through.
  IF COALESCE(current_setting('role', true), '') NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF NEW.project_id IS DISTINCT FROM OLD.project_id
     AND NOT (COALESCE(public.can_write_project(OLD.project_id), false)
              AND COALESCE(public.can_write_project(NEW.project_id), false)) THEN
    RAISE EXCEPTION 'Only the managers and members of both projects can move this to another project.'
      USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME IN ('assets', 'tasks')
     AND (to_jsonb(NEW) ->> 'deleted_at') IS DISTINCT FROM (to_jsonb(OLD) ->> 'deleted_at')
     AND NOT COALESCE(public.can_write_project(OLD.project_id), false) THEN
    RAISE EXCEPTION 'Only the managers and members of this project can put it in the Trash or bring it back.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_move_and_trash_guard() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_assets_move_and_trash_guard
  BEFORE UPDATE OF project_id, deleted_at ON public.assets
  FOR EACH ROW EXECUTE FUNCTION public.fn_move_and_trash_guard();
CREATE OR REPLACE TRIGGER trg_tasks_move_and_trash_guard
  BEFORE UPDATE OF project_id, deleted_at ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.fn_move_and_trash_guard();
CREATE OR REPLACE TRIGGER trg_scenes_move_and_trash_guard
  BEFORE UPDATE OF project_id ON public.scenes
  FOR EACH ROW EXECUTE FUNCTION public.fn_move_and_trash_guard();
CREATE OR REPLACE TRIGGER trg_shots_move_and_trash_guard
  BEFORE UPDATE OF project_id ON public.shots
  FOR EACH ROW EXECUTE FUNCTION public.fn_move_and_trash_guard();
CREATE OR REPLACE TRIGGER trg_levels_move_and_trash_guard
  BEFORE UPDATE OF project_id ON public.levels
  FOR EACH ROW EXECUTE FUNCTION public.fn_move_and_trash_guard();
CREATE OR REPLACE TRIGGER trg_experiences_move_and_trash_guard
  BEFORE UPDATE OF project_id ON public.experiences
  FOR EACH ROW EXECUTE FUNCTION public.fn_move_and_trash_guard();

-- §3c "Assigned to": the membership row read FOR SHARE (else 0150's body) ------------------------
CREATE OR REPLACE FUNCTION public.fn_assignee_active_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.assignee_id IS NOT NULL THEN
    -- FOR SHARE: a deactivation of this person waits for this write to end,
    -- then its clearing trigger sees the assignment; one already made waits
    -- here and is seen as inactive. 0150 read the row without a lock.
    PERFORM 1 FROM public.workspace_members wm
      WHERE wm.workspace_id = NEW.workspace_id
        AND wm.user_id = NEW.assignee_id
        AND wm.is_active
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That person is no longer in this company.'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_assignee_active_guard() FROM PUBLIC, anon, authenticated;

-- Grants as 0033, 0084, 0110 and 0150 left them (CREATE OR REPLACE keeps them; stated again).
REVOKE EXECUTE ON FUNCTION public.can_write_project(uuid)          FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.can_edit_shot_lists(uuid)        FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.can_write_production_items(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.can_write_project(uuid)          TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.can_edit_shot_lists(uuid)        TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.can_write_production_items(uuid) TO authenticated, service_role;

-- §4 Comments --------------------------------------------------------------------------------
COMMENT ON FUNCTION public.can_write_project(uuid) IS
  '0013; 0110 (MO1); 0151: on a personal space, its owner only; otherwise app admin/manager, OR project_role manager/member. A project with no team is the admins'' and company managers'' alone (0151 removed the unstaffed line). Never true for a reviewer seat alone: a reviewer''s rights are can_write_production_items''. Used by every project-scoped entity write policy, fn_trash_authz and can_presign_project_write. Client mirror: project.entity.write in src/permissions/projectRoleMatrix.js (the LOCKSTEP invariant).';
COMMENT ON FUNCTION public.can_edit_shot_lists(uuid) IS
  '0084; 0110 (MO1); 0151: on a personal space, its owner only. Otherwise who may create and edit shot lists, their membership and edits: workspace admin/manager, or a project manager, member OR REVIEWER. A project with no team is the admins'' and company managers'' alone (0151 removed the unstaffed line). NEVER reuse it for scenes, shots, tasks, assets or budgets. Client mirror: project.shotlist.write in src/permissions/projectRoleMatrix.js (the LOCKSTEP invariant).';
COMMENT ON FUNCTION public.fn_move_and_trash_guard() IS
  '0151: on assets, scenes, shots, levels, experiences and tasks, for a client caller: a row moves to another project only if can_write_project admits the caller on both projects, and (assets, tasks) goes into or out of the Trash only if it admits them on the row''s project (42501 otherwise). The reviewer arm of 0150''s rules (can_write_production_items, own task) judges the row''s project and the new row''s; this keeps a reviewer from moving a thing out and deleting it, moving a task in, or restoring from the Trash with an UPDATE that names no row.';
COMMENT ON FUNCTION public.fn_assignee_active_guard() IS
  '0150; 0151: an assignee whose membership is inactive is refused (23514). AFTER, so it judges only a row that passed row security. 0151 reads the membership row FOR SHARE, so an assignment and a deactivation of the same person cannot pass each other.';
COMMENT ON CONSTRAINT task_links_url_chk ON public.task_links IS
  '0150; 0151: an address starts with http:// or https://, has no space, at most 2000 characters. NOT VALID: rows already there were not checked when it was added, but PostgreSQL checks a row again whenever it is changed, so a link whose address does not pass can be removed, not relabelled, until its address is fixed.';
COMMENT ON FUNCTION public.can_write_production_items(uuid) IS
  '0150; 0151: who may create and change a project''s assets, scenes, shots, levels and experiences, and work on their own tasks and those tasks'' links: can_write_project, or a reviewer seat on the project (a personal space: its owner only). Never NULL. Called by the INSERT and UPDATE rules of those five tables, tasks_update and the three write rules of task_links (0150), whose own conditions keep a reviewer out of the Trash and off other people''s tasks. Client mirror: project.items.write in src/permissions/projectRoleMatrix.js; build 1''s project_access_verdict.can_write_items follows it.';

-- §5 Post-conditions -------------------------------------------------------------------------
DO $$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.can_write_project(uuid)'::regprocedure)
       IS DISTINCT FROM 'c8a421e25ebe7b9b4240bb807746cad0'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.can_edit_shot_lists(uuid)'::regprocedure)
       IS DISTINCT FROM '1e7b080d431cc0f34998f6aaab44c02f'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.can_write_production_items(uuid)'::regprocedure)
       IS DISTINCT FROM '50fbb1cb748532f85d8d5dfda376324f' THEN
    RAISE EXCEPTION '0151 post-condition: a body is not this file''s';
  END IF;
  -- The guard: on the six tables, BEFORE UPDATE OF exactly its columns, row level, enabled.
  IF (SELECT count(*) FROM pg_trigger t
       WHERE NOT t.tgisinternal AND t.tgenabled = 'O'
         AND t.tgfoid = 'public.fn_move_and_trash_guard()'::regprocedure
         AND (t.tgtype & 1) = 1 AND (t.tgtype & 2) = 2 AND (t.tgtype & 16) = 16
         AND (SELECT string_agg(a.attname, ',' ORDER BY a.attname)
                FROM unnest(t.tgattr) k JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = k)
             = CASE WHEN t.tgrelid IN ('public.assets'::regclass, 'public.tasks'::regclass)
                    THEN 'deleted_at,project_id' ELSE 'project_id' END
         AND t.tgrelid IN ('public.assets'::regclass, 'public.scenes'::regclass, 'public.shots'::regclass,
                           'public.levels'::regclass, 'public.experiences'::regclass, 'public.tasks'::regclass)) <> 6 THEN
    RAISE EXCEPTION '0151 post-condition: the move and Trash guard is not BEFORE UPDATE OF its columns, row level, on all six tables';
  END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_move_and_trash_guard()'::regprocedure)
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.fn_move_and_trash_guard()'::regprocedure)
        IS DISTINCT FROM '09b215fae55a5309e8d42c4941c18596'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.fn_assignee_active_guard()'::regprocedure)
        IS DISTINCT FROM '12549e83916ed18cd7cb53f1ad7547c2'
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_assignee_active_guard()'::regprocedure)
     OR has_function_privilege('authenticated', 'public.fn_move_and_trash_guard()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_move_and_trash_guard()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_assignee_active_guard()', 'EXECUTE') THEN
    RAISE EXCEPTION '0151 post-condition: a guard''s body, security or grants are not this file''s (move and Trash: INVOKER; active assignee: DEFINER; no client executes either)';
  END IF;
  -- can_comment_project keeps 0110's body (its no-team line stays).
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.can_comment_project(uuid)'::regprocedure)
       IS DISTINCT FROM 'cea48afd899bc63f1ba885848c26ca35' THEN
    RAISE EXCEPTION '0151 post-condition: can_comment_project is not 0110''s body';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.can_write_project(uuid)'::regprocedure)
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.can_edit_shot_lists(uuid)'::regprocedure)
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.can_write_production_items(uuid)'::regprocedure) THEN
    RAISE EXCEPTION '0151 post-condition: the three functions must stay SECURITY DEFINER (they read project_members inside policies)';
  END IF;
  IF has_function_privilege('anon', 'public.can_write_project(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.can_edit_shot_lists(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.can_write_production_items(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.can_write_project(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.can_edit_shot_lists(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.can_write_production_items(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0151 post-condition: EXECUTE grants are not as written (authenticated yes, anon no)';
  END IF;
END $$;
